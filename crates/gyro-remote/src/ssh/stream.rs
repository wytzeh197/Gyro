//! Multiplexed requests and live events over an authenticated SSH byte stream.
use crate::{
    transport::{read_frame, write_frame, Handler},
    Operation, RemoteEvent, Request, Response,
};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    sync::{broadcast, mpsc, oneshot, Mutex},
    task::{JoinHandle, JoinSet},
};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Handshake {
    pub version: u32,
    pub client_id: Uuid,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum Frame {
    Response(Response),
    Event(RemoteEvent),
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
enum ClientFrame {
    Request(Request),
    Unwatch(Uuid),
}
// No pending-map operation spans an await. A synchronous lock lets a cancelled
// request remove its entry immediately from Drop, including during shutdown.
type Pending = Arc<std::sync::Mutex<HashMap<Uuid, Option<oneshot::Sender<Response>>>>>;
type Writer = Arc<Mutex<Option<Box<dyn AsyncWrite + Unpin + Send>>>>;

fn close_writer(writer: &Writer) {
    if let Ok(mut slot) = writer.try_lock() {
        slot.take();
    } else if let Ok(runtime) = tokio::runtime::Handle::try_current() {
        // An interrupted frame may still own the lock while its Drop guard
        // closes us. Retire the pipe as soon as that guard releases it.
        let writer = writer.clone();
        runtime.spawn(async move {
            writer.lock().await.take();
        });
    }
}

struct PendingRequest<'a> {
    client: &'a Client,
    id: Uuid,
}
impl Drop for PendingRequest<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.client.pending.lock() {
            pending.remove(&self.id);
        }
    }
}

struct FrameWrite<'a> {
    client: &'a Client,
    complete: bool,
}
impl Drop for FrameWrite<'_> {
    fn drop(&mut self) {
        if !self.complete {
            // A partial length/body cannot be followed by another frame. This
            // also runs when the caller drops the request future mid-write.
            self.client.close();
        }
    }
}

pub struct Client {
    writer: Writer,
    pending: Pending,
    events: broadcast::Sender<RemoteEvent>,
    closed: Arc<AtomicBool>,
    reader: JoinHandle<()>,
    shutdown: tokio::sync::watch::Sender<bool>,
}
impl Client {
    pub async fn open<R, W>(mut reader: R, mut writer: W, client_id: Uuid) -> Result<Arc<Self>>
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        write_frame(
            &mut writer,
            &Handshake {
                version: 1,
                client_id,
            },
        )
        .await?;
        let pending: Pending = Arc::new(std::sync::Mutex::new(HashMap::new()));
        let (events, _) = broadcast::channel(256);
        let closed = Arc::new(AtomicBool::new(false));
        let (shutdown, _) = tokio::sync::watch::channel(false);
        let shutdown_reader = shutdown.clone();
        let writer: Writer = Arc::new(Mutex::new(Some(Box::new(writer))));
        let reader_writer = writer.clone();
        let p = pending.clone();
        let e = events.clone();
        let c = closed.clone();
        let task = tokio::spawn(async move {
            while let Ok(frame) = read_frame::<Frame, _>(&mut reader).await {
                match frame {
                    Frame::Response(response) => {
                        // Keep the ID reserved until its owning request settles.
                        // Otherwise that request's cleanup could remove a newer
                        // request reusing the same ID after response delivery.
                        if let Some(sender) = p
                            .lock()
                            .ok()
                            .and_then(|mut p| p.get_mut(&response.id).and_then(Option::take))
                        {
                            let _ = sender.send(response);
                        }
                    }
                    Frame::Event(event) => {
                        let _ = e.send(event);
                    }
                }
            }
            c.store(true, Ordering::SeqCst);
            shutdown_reader.send_replace(true);
            close_writer(&reader_writer);
            if let Ok(mut pending) = p.lock() {
                pending.clear();
            }
            let _ = e.send(RemoteEvent {
                session_id: String::new(),
                topic: "resync".into(),
                payload: serde_json::json!({"streamClosed":true}),
            });
        });
        Ok(Arc::new(Self {
            writer,
            pending,
            events,
            closed,
            reader: task,
            shutdown,
        }))
    }
    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
    pub(super) async fn closed(&self) {
        let mut shutdown = self.shutdown.subscribe();
        let _ = shutdown.wait_for(|closed| *closed).await;
    }
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.shutdown.send_replace(true);
        close_writer(&self.writer);
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
        let _ = self.events.send(RemoteEvent {
            session_id: String::new(),
            topic: "resync".into(),
            payload: serde_json::json!({"streamClosed":true}),
        });
        self.reader.abort();
    }
    pub async fn request(&self, request: Request) -> Result<Response> {
        if self.is_closed() {
            bail!("SSH connection closed. Reconnect to the host.");
        }
        let mut shutdown = self.shutdown.subscribe();
        let id = request.id;
        let (send, receive) = oneshot::channel();
        {
            let mut pending = self
                .pending
                .lock()
                .map_err(|_| anyhow::anyhow!("SSH requests unavailable"))?;
            if pending.len() >= 16 {
                bail!("Too many simultaneous SSH requests");
            }
            if pending.contains_key(&id) {
                bail!("This request is already in flight");
            }
            pending.insert(id, Some(send));
        }
        let _pending = PendingRequest { client: self, id };
        let result = tokio::time::timeout(Duration::from_secs(90), async {
            tokio::select! {
                _ = shutdown.wait_for(|closed| *closed) => bail!("SSH connection closed; refresh before retrying an action"),
                result = async {
                    self.send(&ClientFrame::Request(request)).await?;
                    receive.await.context("SSH connection closed; refresh before retrying an action")
                } => result,
            }
        })
        .await
        .context("SSH request timed out; its outcome may be uncertain. Refresh before retrying.")
        .and_then(|r| r);
        if result.is_err() {
            self.close();
        }
        result
    }
    async fn send(&self, frame: &ClientFrame) -> Result<()> {
        let mut writer = self.writer.lock().await;
        // A queued writer must recheck after a preceding interrupted write.
        if self.is_closed() {
            bail!("SSH connection closed. Reconnect to the host.");
        }
        let mut write = FrameWrite {
            client: self,
            complete: false,
        };
        write_frame(writer.as_mut().context("SSH connection closed")?, frame).await?;
        write.complete = true;
        Ok(())
    }
    pub async fn watch(
        self: &Arc<Self>,
        request: Request,
        callback: Arc<dyn Fn(RemoteEvent) + Send + Sync>,
    ) -> Result<JoinHandle<()>> {
        let session = request
            .operation
            .session_id()
            .context("Missing watch session")?
            .to_string();
        let mut events = self.events.subscribe();
        let watch_id = request.id;
        struct Unwatch(std::sync::Weak<Client>, Uuid);
        impl Drop for Unwatch {
            fn drop(&mut self) {
                if let Some(client) = self.0.upgrade() {
                    let id = self.1;
                    if let Ok(handle) = tokio::runtime::Handle::try_current() {
                        handle.spawn(async move {
                            let _ = client.unwatch(id).await;
                        });
                    }
                }
            }
        }
        let guard = Unwatch(Arc::downgrade(self), watch_id);
        self.request(request)
            .await?
            .into_result()
            .map_err(anyhow::Error::msg)?;
        Ok(tokio::spawn(async move {
            let _guard = guard;
            loop {
                match events.recv().await {
                    Ok(event)
                        if event.session_id == session
                            || (event.session_id.is_empty()
                                && event.topic == "resync"
                                && event.payload.get("streamClosed").and_then(|v| v.as_bool())
                                    == Some(true)) =>
                    {
                        let closed = event.topic == "resync"
                            && event.payload.get("streamClosed").and_then(|v| v.as_bool())
                                == Some(true);
                        callback(RemoteEvent {
                            session_id: session.clone(),
                            ..event
                        });
                        if closed {
                            break;
                        }
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(_)) => callback(RemoteEvent {
                        session_id: session.clone(),
                        topic: "resync".into(),
                        payload: serde_json::Value::Null,
                    }),
                    Err(_) => break,
                }
            }
        }))
    }
    async fn unwatch(&self, id: Uuid) -> Result<()> {
        if self.is_closed() {
            return Ok(());
        }
        let result = tokio::time::timeout(Duration::from_secs(5), async {
            self.send(&ClientFrame::Unwatch(id)).await
        })
        .await;
        match result {
            Ok(Ok(())) => Ok(()),
            _ => {
                self.close();
                bail!("SSH watch cancellation failed")
            }
        }
    }
}
impl Drop for Client {
    fn drop(&mut self) {
        self.close();
    }
}

/// The caller must authenticate the local Unix peer before entering this protocol.
pub async fn serve<S>(
    stream: S,
    handler: Handler,
    events: broadcast::Sender<RemoteEvent>,
    cleanup: Arc<dyn Fn(&str) + Send + Sync>,
    active: Arc<std::sync::Mutex<HashMap<String, usize>>>,
) -> Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (mut reader, mut writer) = tokio::io::split(stream);
    let handshake: Handshake =
        tokio::time::timeout(Duration::from_secs(10), read_frame(&mut reader)).await??;
    if handshake.version != 1 {
        bail!("Unsupported SSH protocol version");
    }
    // This namespace can never be an Iroh identity. Only this authenticated
    // same-user Unix socket may supply it to the normal host operation handler.
    let peer = format!("ssh:{}", handshake.client_id);
    *active
        .lock()
        .map_err(|_| anyhow::anyhow!("SSH admission unavailable"))?
        .entry(peer.clone())
        .or_default() += 1;
    struct Cleanup(
        String,
        Arc<dyn Fn(&str) + Send + Sync>,
        Arc<std::sync::Mutex<HashMap<String, usize>>>,
    );
    impl Drop for Cleanup {
        fn drop(&mut self) {
            if let Ok(mut active) = self.2.lock() {
                if let Some(count) = active.get_mut(&self.0) {
                    *count -= 1;
                    if *count > 0 {
                        return;
                    }
                }
                active.remove(&self.0);
                (self.1)(&self.0);
            }
        }
    }
    let _cleanup = Cleanup(peer.clone(), cleanup, active);
    let (out, mut outgoing) = mpsc::channel::<Frame>(32);
    let watched = Arc::new(Mutex::new(HashMap::<Uuid, Request>::new()));
    let mut tasks = JoinSet::new();
    tasks.spawn(async move {
        while let Some(frame) = outgoing.recv().await {
            write_frame(&mut writer, &frame).await?;
        }
        Ok::<_, anyhow::Error>(())
    });
    let watch = watched.clone();
    let watch_out = out.clone();
    let watch_handler = handler.clone();
    let watch_peer = peer.clone();
    let mut receiver = events.subscribe();
    tasks.spawn(async move {
        loop {
            let event = receiver.recv().await;
            let watches = watch.lock().await.clone();
            if matches!(event, Err(broadcast::error::RecvError::Closed)) {
                break;
            }
            let mut delivered = std::collections::HashSet::new();
            for request in watches.values() {
                let session = request.operation.session_id().unwrap_or_default();
                if delivered.contains(session) {
                    continue;
                }
                let relevant = match &event {
                    Ok(e) => {
                        (e.session_id == session && e.visible_to(&watch_peer))
                            || (e.topic == "revoked" && e.payload.as_str() == Some(&watch_peer))
                    }
                    Err(_) => true,
                };
                if !relevant {
                    continue;
                }
                let revoked =
                    matches!(&event, Ok(e) if e.topic == "scopeRevoked" || e.topic == "revoked");
                let allowed = !revoked
                    && watch_handler(watch_peer.clone(), request.clone())
                        .await
                        .error
                        .is_none();
                let mut current = watch.lock().await;
                if !current.contains_key(&request.id) {
                    continue;
                }
                let message = if !allowed {
                    current.retain(|_, r| r.operation.session_id() != Some(session));
                    RemoteEvent {
                        session_id: session.into(),
                        topic: "resync".into(),
                        payload: serde_json::json!({"streamClosed":true}),
                    }
                } else if let Ok(e) = &event {
                    e.clone()
                } else {
                    RemoteEvent {
                        session_id: session.into(),
                        topic: "resync".into(),
                        payload: serde_json::Value::Null,
                    }
                };
                drop(current);
                watch_out.send(Frame::Event(message)).await?;
                delivered.insert(session);
            }
        }
        Ok::<_, anyhow::Error>(())
    });
    let limits = Arc::new(tokio::sync::Semaphore::new(16));
    let work = async {
        loop {
            let frame: ClientFrame = {
                // read_frame consumes a length and then a body. Keep that same
                // future alive while reaping handlers, or partial bytes vanish.
                let next = read_frame(&mut reader);
                tokio::pin!(next);
                loop {
                    tokio::select! {
                        request = &mut next => break request?,
                        completed = tasks.join_next(), if !tasks.is_empty() => {
                            if let Some(result) = completed { result??; }
                        }
                    }
                }
            };
            let request = match frame {
                ClientFrame::Request(request) => request,
                ClientFrame::Unwatch(id) => {
                    let mut current = watched.lock().await;
                    current.remove(&id);
                    continue;
                }
            };
            let Ok(permit) = limits.clone().try_acquire_owned() else {
                out.send(Frame::Response(Response::result(
                    request.id,
                    Err("Host is busy; try again".into()),
                )))
                .await?;
                continue;
            };
            // Register watches before their acknowledgement, so events cannot fall
            // into a subscription gap. Handler admission still gates delivery.
            let watch_request = matches!(request.operation, Operation::Watch { .. });
            if watch_request {
                let mut current = watched.lock().await;
                if current.len() >= 8 || current.contains_key(&request.id) {
                    drop(current);
                    out.send(Frame::Response(Response::result(
                        request.id,
                        Err("Watch limit reached".into()),
                    )))
                    .await?;
                    continue;
                }
                current.insert(request.id, request.clone());
            }
            let reservations = watched.clone();
            let handler = handler.clone();
            let peer = peer.clone();
            let out = out.clone();
            tasks.spawn(async move {
                let _permit = permit;
                let response = handler(peer, request).await;
                let id = response.id;
                if watch_request && response.error.is_some() {
                    reservations.lock().await.remove(&id);
                }
                let frame = Frame::Response(response);
                if serde_json::to_vec(&frame)?.len() > crate::protocol::MAX_FRAME {
                    out.send(Frame::Response(Response::result(id, Err("Remote response exceeds its size limit. Open a smaller history page or file.".into())))).await?;
                } else { out.send(frame).await?; }
                Ok::<_, anyhow::Error>(())
            });
            // Reap completed work so a long-lived SSH session stays bounded.
            while let Some(result) = tasks.try_join_next() {
                result??;
            }
        }
        #[allow(unreachable_code)]
        Ok::<_, anyhow::Error>(())
    };
    work.await
}
