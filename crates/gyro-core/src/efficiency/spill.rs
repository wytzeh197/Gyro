//! Spill: retire oversized tool evidence into a stable address plus a head/tail preview.
//! Pure local computation — no model call, no extra round trip, no per-model price table.
use serde::{
    de::{DeserializeSeed, IgnoredAny, MapAccess, Visitor},
    Deserialize, Serialize,
};
use std::{
    collections::VecDeque,
    fs,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::SystemTime,
};

/// Head bytes kept inline, enough for the model to recognize which payload this was.
pub const SPILL_HEAD_BYTES: usize = 1_200;
/// Tail bytes kept inline; tool output usually ends with the line that matters.
pub const SPILL_TAIL_BYTES: usize = 600;
/// Text this short is never spilled: the preview would not pay for its own bookkeeping.
pub const SPILL_MIN_BYTES: usize = SPILL_HEAD_BYTES + SPILL_TAIL_BYTES + 400;
pub const SPILL_PREFIX: &str = "spill://";
const SLUG_LIMIT: usize = 24;

/// Whether `value` addresses a retired copy rather than a file in the workspace.
pub fn is_address(value: &str) -> bool {
    value.starts_with(SPILL_PREFIX)
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct Preview {
    /// Text to place in the message: unchanged when nothing was elided.
    pub text: String,
    /// Stable address of the full copy, empty when the text fits inline.
    pub address: String,
    pub original_bytes: usize,
    pub kept_bytes: usize,
}

impl Preview {
    pub fn spilled(&self) -> bool {
        !self.address.is_empty()
    }
    pub fn elided_bytes(&self) -> usize {
        self.original_bytes.saturating_sub(self.kept_bytes)
    }
}

/// FNV-1a: stable across restarts and re-reads, so an address never churns. Dependency-free on
/// purpose — a hash here is an identifier, not a security boundary.
pub fn digest(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

pub fn slug(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars() {
        if out.len() >= SLUG_LIMIT {
            break;
        }
        let lowered = ch.to_ascii_lowercase();
        out.push(
            if lowered.is_ascii_alphanumeric() || lowered == '-' || lowered == '_' {
                lowered
            } else {
                '-'
            },
        );
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "unknown".to_owned()
    } else {
        trimmed.to_owned()
    }
}

pub fn address(capability: &str, tool: &str, text: &str) -> String {
    format!(
        "{SPILL_PREFIX}{}/{}/{}",
        slug(capability),
        slug(tool),
        digest(text.as_bytes())
    )
}

fn floor_bound(text: &str, mut index: usize) -> usize {
    index = index.min(text.len());
    while index > 0 && !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn ceil_bound(text: &str, mut index: usize) -> usize {
    index = index.min(text.len());
    while index < text.len() && !text.is_char_boundary(index) {
        index += 1;
    }
    index
}

/// Replace the middle of `text` with a pointer that names its exact size and address. The head and
/// tail are preserved on UTF-8 boundaries so the preview never splits a multi-byte character.
pub fn preview(capability: &str, tool: &str, text: &str) -> Preview {
    preview_with(
        capability,
        tool,
        text,
        SPILL_MIN_BYTES,
        SPILL_HEAD_BYTES,
        SPILL_TAIL_BYTES,
    )
}

/// Preview one text field from a complete JSON snapshot. The fragment gives
/// access to the original field without a second copy on disk.
pub(super) fn result_field_preview(text: &str, address: &str, field: &str) -> (String, usize) {
    let head = floor_bound(text, SPILL_HEAD_BYTES);
    let tail = ceil_bound(text, text.len() - SPILL_TAIL_BYTES);
    let elided = tail - head;
    (
        format!(
            "{}\n\n[{elided} bytes elided. Call gyro_workspace_read with path `{address}#{field}`.]\n\n{}",
            &text[..head], &text[tail..]
        ),
        elided,
    )
}

/// Smallest and largest inline window a fresh read may be given.
pub const FRESH_READ_MIN_BYTES: usize = 4 * 1024;
pub const FRESH_READ_DEFAULT_BYTES: usize = 8 * 1024;
pub const FRESH_READ_MAX_BYTES: usize = 16 * 1024;

/// Like [`preview`], but text up to `inline_bytes` stays whole and a longer
/// text keeps two thirds of that window as head and one third as tail. The
/// window is clamped to [`FRESH_READ_MIN_BYTES`]..=[`FRESH_READ_MAX_BYTES`].
pub fn preview_within(capability: &str, tool: &str, text: &str, inline_bytes: usize) -> Preview {
    let window = inline_bytes.clamp(FRESH_READ_MIN_BYTES, FRESH_READ_MAX_BYTES);
    // The marker line costs ~120 bytes, so the kept text plus marker fits the window.
    let kept = window - 200;
    let head = kept * 2 / 3;
    preview_with(capability, tool, text, window + 1, head, kept - head)
}

/// A failing log keeps a short head and the tail, where the assertion lands.
/// The preview stays under [`SPILL_MIN_BYTES`] so a later head/tail spill leaves it.
pub fn preview_failure(capability: &str, tool: &str, text: &str) -> Preview {
    const HEAD: usize = 240;
    let tail = SPILL_HEAD_BYTES + SPILL_TAIL_BYTES - HEAD;
    preview_with(capability, tool, text, SPILL_MIN_BYTES, HEAD, tail)
}

fn preview_with(
    capability: &str,
    tool: &str,
    text: &str,
    min_bytes: usize,
    head_bytes: usize,
    tail_bytes: usize,
) -> Preview {
    let original = text.len();
    if original < min_bytes {
        return Preview {
            text: text.to_owned(),
            address: String::new(),
            original_bytes: original,
            kept_bytes: original,
        };
    }
    let head = floor_bound(text, head_bytes);
    let tail = ceil_bound(text, original - tail_bytes);
    let address = address(capability, tool, text);
    if tail <= head {
        return Preview {
            text: format!(
                "[{original} bytes elided · {address} · read that address for the full copy]"
            ),
            address,
            original_bytes: original,
            kept_bytes: 0,
        };
    }
    let elided = tail.saturating_sub(head);
    Preview {
        text: format!(
            "{}\n\n[{elided} bytes elided · full copy at {address} · read that address for the omitted middle]\n\n{}",
            &text[..head],
            &text[tail..]
        ),
        address,
        original_bytes: original,
        kept_bytes: head + (original - tail),
    }
}

/// A path and line range taken from a payload. Spill retirement points at the
/// spill address instead of asking for this re-read.
pub fn retrieval_hint(data: &serde_json::Value) -> Option<String> {
    let object = data.as_object()?;
    let path = object.get("path").and_then(|value| value.as_str())?;
    let start = object.get("line").and_then(|value| value.as_u64());
    let end = object
        .get("endLine")
        .and_then(|value| value.as_u64())
        .or(start);
    match (start, end) {
        (Some(start), Some(end)) => Some(format!("re-read path={path} line={start} endLine={end}")),
        _ => Some(format!("re-read path={path}")),
    }
}

/// Durable copy of spilled text. Deliberately a plain directory of files: readable with the tools
/// already available, with no index that can drift from the content.
#[derive(Clone, Debug)]
pub struct SpillStore {
    root: PathBuf,
    writes: Arc<AtomicUsize>,
}

impl SpillStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            writes: Default::default(),
        }
    }
    pub fn root(&self) -> &Path {
        &self.root
    }
    pub fn path_for(&self, address: &str) -> PathBuf {
        self.root
            .join(format!("{}.txt", digest(address.as_bytes())))
    }
    /// Write the full copy atomically, so a crash never leaves a half-written spill behind.
    pub fn save(&self, address: &str, text: &str) -> io::Result<PathBuf> {
        fs::create_dir_all(&self.root)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let meta = fs::symlink_metadata(&self.root)?;
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "spill root must be a regular directory",
                ));
            }
            if meta.permissions().mode() & 0o7777 != 0o700 {
                fs::set_permissions(&self.root, fs::Permissions::from_mode(0o700))?;
            }
        }
        let path = self.path_for(address);
        // Independent readers can spill identical evidence concurrently.
        let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        {
            use std::io::Write;
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
            }
            let mut file = options.open(&temp)?;
            file.write_all(text.as_bytes())?;
        }
        restrict(&temp)?;
        fs::rename(&temp, &path)?;
        Ok(path)
    }
    pub fn load(&self, address: &str) -> io::Result<Option<String>> {
        match fs::read_to_string(self.path_for(address)) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }
    /// Keep the `keep` most recently written spills; returns how many were removed.
    pub fn gc(&self, keep: usize) -> io::Result<usize> {
        let Ok(directory) = fs::read_dir(&self.root) else {
            return Ok(0);
        };
        let stale_tmp_cutoff = SystemTime::now()
            .checked_sub(std::time::Duration::from_secs(3600))
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let mut entries = Vec::new();
        for entry in directory.flatten() {
            let name = entry.file_name();
            let ext = Path::new(&name).extension();
            if ext.is_some_and(|ext| ext == "txt") {
                entries.push(entry);
            } else if ext.is_some_and(|ext| ext == "tmp") {
                let modified = entry
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .unwrap_or(SystemTime::UNIX_EPOCH);
                if modified <= stale_tmp_cutoff {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        if entries.len() <= keep {
            return Ok(0);
        }
        // The usual sweep is only a count. Read timestamps when ranking will
        // actually decide which files to evict.
        let mut entries = entries
            .into_iter()
            .map(|entry| {
                let modified = entry
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .unwrap_or(SystemTime::UNIX_EPOCH);
                (modified, entry.path())
            })
            .collect::<Vec<_>>();
        entries.sort_by(|left, right| right.0.cmp(&left.0));
        let mut removed = 0;
        for (_, path) in entries.into_iter().skip(keep) {
            if fs::remove_file(path).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    }

    /// The legacy local-owner cache when no session scope is bound.
    /// `GYRO_SPILL_DIR` overrides this cache. Session-scoped model copies use
    /// the host's explicit GyroPaths instead, including isolated test paths.
    /// `None` only when the platform has no data directory.
    pub fn app_data() -> Option<Self> {
        if let Ok(dir) = std::env::var("GYRO_SPILL_DIR") {
            if !dir.is_empty() {
                return Some(Self::new(dir));
            }
        }
        Some(Self::new(dirs::data_dir()?.join("Gyro").join("spill")))
    }
}

/// How many spilled copies the store keeps before the oldest are swept.
const SPILL_KEEP: usize = 512;
const SPILL_SWEEP_INTERVAL: usize = 64;
const MAX_TRACKED_SPILL_SESSIONS: usize = 128;

/// Remember the sweep cadence between scopes, including the separate tool
/// calls of a native MCP worker. An evicted counter starts with a sweep again.
struct SpillWriteCounters {
    recent: VecDeque<(PathBuf, Arc<AtomicUsize>)>,
}

impl SpillWriteCounters {
    fn store(&mut self, root: PathBuf) -> SpillStore {
        let writes = self
            .recent
            .iter()
            .position(|(path, _)| *path == root)
            .and_then(|index| self.recent.remove(index))
            .map(|(_, writes)| writes)
            .unwrap_or_default();
        if self.recent.len() == MAX_TRACKED_SPILL_SESSIONS {
            self.recent.pop_front();
        }
        self.recent.push_back((root.clone(), Arc::clone(&writes)));
        SpillStore { root, writes }
    }
}

thread_local! {
    static SCOPED_STORE: std::cell::RefCell<Option<SpillStore>> = const { std::cell::RefCell::new(None) };
}

/// Bind spill production to a host-verified session on this worker. Entry
/// points on other workers/processes must bind their own verified context.
/// The guard cannot move to another thread and nested calls restore the owner.
pub struct SessionScope {
    previous: Option<SpillStore>,
    _same_thread: std::marker::PhantomData<std::rc::Rc<()>>,
}

impl SessionScope {
    pub fn start(paths: &crate::GyroPaths, session: uuid::Uuid) -> Self {
        static WRITES: Mutex<SpillWriteCounters> = Mutex::new(SpillWriteCounters {
            recent: VecDeque::new(),
        });
        let store = WRITES
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .store(session_root(paths, session));
        Self {
            previous: SCOPED_STORE.with(|current| current.replace(Some(store))),
            _same_thread: std::marker::PhantomData,
        }
    }
}

fn session_root(paths: &crate::GyroPaths, session: uuid::Uuid) -> PathBuf {
    paths
        .base_dir
        .join("spill")
        .join("sessions")
        .join(session.to_string())
}

/// Called after explicit session deletion, including its delegated children.
/// Never follow a replaced cache parent outside the owned data tree.
pub(crate) fn remove_session(paths: &crate::GyroPaths, session: uuid::Uuid) -> io::Result<()> {
    for parent in [
        paths.base_dir.join("spill"),
        paths.base_dir.join("spill/sessions"),
    ] {
        match fs::symlink_metadata(&parent) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "spill cache parent is a symlink",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        }
    }
    let root = session_root(paths, session);
    match fs::symlink_metadata(&root) {
        Ok(metadata) if metadata.file_type().is_symlink() => fs::remove_file(root),
        Ok(_) => fs::remove_dir_all(root),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

impl Drop for SessionScope {
    fn drop(&mut self) {
        SCOPED_STORE.with(|current| current.replace(self.previous.take()));
    }
}

pub(super) fn has_session_scope() -> bool {
    SCOPED_STORE.with(|current| current.borrow().is_some())
}

/// Model-facing reads require the session scope established by the host. A
/// content-derived address is an identifier, never proof of authorization.
/// Older unscoped cache entries are deliberately not used as a fallback.
pub fn read_scoped_window(
    address: &str,
    offset: usize,
    limit: usize,
) -> io::Result<Option<SpillRead>> {
    let address = ReadAddress::parse(address)?;
    let store = SCOPED_STORE
        .with(|current| current.borrow().clone())
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                "spill read requires a verified session scope",
            )
        })?;
    read_window_from(&store, address, offset, limit)
}

/// Verify a previously returned page before substituting a reference to it.
/// Plain copies read only the given span. Field references use the same
/// decoding and offsets as a recovery read.
pub(super) fn scoped_window_matches(
    address: &str,
    offset: usize,
    total_bytes: usize,
    text: &str,
) -> bool {
    fn matches(
        store: &SpillStore,
        address: &str,
        offset: usize,
        total_bytes: usize,
        text: &str,
    ) -> io::Result<bool> {
        let address = ReadAddress::parse(address)?;
        if address.field.is_some() {
            return Ok(
                read_window_from(store, address, offset, text.len())?.is_some_and(|page| {
                    page.offset == offset && page.total_bytes == total_bytes && page.text == text
                }),
            );
        }
        let mut file = fs::File::open(store.path_for(address.copy))?;
        if file.metadata()?.len() != total_bytes as u64 {
            return Ok(false);
        }
        file.seek(SeekFrom::Start(offset as u64))?;
        let mut buffer = [0; 8192];
        for expected in text.as_bytes().chunks(buffer.len()) {
            let read = &mut buffer[..expected.len()];
            file.read_exact(read)?;
            if read != expected {
                return Ok(false);
            }
        }
        Ok(true)
    }
    let store = SCOPED_STORE.with(|current| current.borrow().clone());
    store.is_some_and(|store| matches(&store, address, offset, total_bytes, text).unwrap_or(false))
}

/// A process-wide store, resolved once. Retirement runs on every provider call and must never fail
/// because a directory is missing, so this is best-effort and never surfaces an error.
fn session_store() -> Option<&'static SpillStore> {
    use std::sync::OnceLock;
    static STORE: OnceLock<Option<SpillStore>> = OnceLock::new();
    STORE.get_or_init(SpillStore::app_data).as_ref()
}

/// Put the full copy of a spilled value on disk, so the address quoted in its preview resolves.
/// Returns whether the copy is readable; `false` means the preview is all there is.
pub fn persist(address: &str, text: &str) -> bool {
    let store = SCOPED_STORE
        .with(|current| current.borrow().clone())
        .or_else(|| session_store().cloned());
    let Some(store) = store else {
        return false;
    };
    let saved = store.save(address, text).is_ok();
    // Sweep occasionally rather than on a timer: this is a cache, so dropping old copies is
    // expected, and a write-count trigger costs nothing on the hot path.
    // Each namespace has its own count. The first write in a process also
    // sweeps copies carried over from earlier processes.
    if store.writes.fetch_add(1, Ordering::Relaxed) % SPILL_SWEEP_INTERVAL == 0 {
        let _ = store.gc(SPILL_KEEP);
    }
    saved
}

/// How much of a copy one read returns by default. Bounded because the whole reason a preview
/// quoted an address instead of the value is that the value was too expensive to carry; a reader
/// that always returned everything would undo the saving it exists to serve.
pub const SPILL_READ_WINDOW: usize = 8 * 1024;

/// One addressed window of a spilled copy. It carries its own address and byte range, so a
/// follow-up read is a copy of one number rather than arithmetic on the caller's side.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpillRead {
    pub address: String,
    pub text: String,
    /// Byte offset this window starts at, always on a character boundary.
    pub offset: usize,
    /// Size of the whole copy, not of this window.
    pub total_bytes: usize,
}

impl SpillRead {
    /// Whether the copy continues past this window.
    pub fn truncated(&self) -> bool {
        self.offset + self.text.len() < self.total_bytes
    }

    /// Where the next window starts, when there is one.
    pub fn next_offset(&self) -> Option<usize> {
        self.truncated().then_some(self.offset + self.text.len())
    }

    /// Address-stamped readback. The header is what stops a window being mistaken for the whole
    /// copy, and what makes the next read a single number to copy rather than a guess.
    pub fn render(&self) -> String {
        let end = self.offset + self.text.len();
        let header = match self.next_offset() {
            Some(next) => format!(
                "{} · bytes {end} of {} · next offset={next}",
                self.address, self.total_bytes
            ),
            None => format!(
                "{} · bytes {end} of {} · complete",
                self.address, self.total_bytes
            ),
        };
        match self.text.is_empty() {
            true => header,
            false => format!("{header}\n{}", self.text),
        }
    }
}

/// Read a spilled copy through the address its preview quoted.
///
/// `Ok(None)` is the normal meaning of "there is no copy here": evicted by the sweep, or this
/// machine never had a data directory to write it to. The preview is then all there is, which is a
/// smaller loss than an error the caller has to distinguish from a bug.
pub fn read(address: &str) -> io::Result<Option<SpillRead>> {
    read_window(address, 0, SPILL_READ_WINDOW)
}

/// Read one window of a spilled copy, starting `offset` bytes in.
///
/// Plain copies read the requested span plus up to three bytes on either side
/// for UTF-8 alignment. A field reference reads the selected JSON text field
/// and uses offsets into its decoded text.
pub fn read_window(address: &str, offset: usize, limit: usize) -> io::Result<Option<SpillRead>> {
    let address = ReadAddress::parse(address)?;
    let Some(store) = session_store() else {
        return Ok(None);
    };
    read_window_from(store, address, offset, limit)
}

fn read_window_from(
    store: &SpillStore,
    address: ReadAddress<'_>,
    offset: usize,
    limit: usize,
) -> io::Result<Option<SpillRead>> {
    let mut file = match fs::File::open(store.path_for(address.copy)) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if let Some(field) = address.field {
        return read_result_field(
            file,
            field,
            TextWindow {
                address: address.requested,
                offset,
                limit,
            },
        )
        .map(Some);
    }
    let total_bytes = usize::try_from(file.metadata()?.len()).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "spill copy is larger than this process can address",
        )
    })?;
    let (start, text) = read_aligned_window(&mut file, total_bytes, offset, limit)?;
    Ok(Some(SpillRead {
        address: address.requested.to_owned(),
        text,
        offset: start,
        total_bytes,
    }))
}

#[derive(Clone, Copy)]
struct TextWindow<'a> {
    address: &'a str,
    offset: usize,
    limit: usize,
}

impl<'de> DeserializeSeed<'de> for TextWindow<'_> {
    type Value = SpillRead;

    fn deserialize<D: serde::Deserializer<'de>>(self, input: D) -> Result<SpillRead, D::Error> {
        input.deserialize_str(self)
    }
}

impl<'de> Visitor<'de> for TextWindow<'_> {
    type Value = SpillRead;

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("a spill text field")
    }

    fn visit_str<E: serde::de::Error>(self, text: &str) -> Result<SpillRead, E> {
        let start = floor_bound(text, self.offset);
        let end = ceil_bound(text, start.saturating_add(self.limit));
        Ok(SpillRead {
            address: self.address.to_owned(),
            text: text[start..end].to_owned(),
            offset: start,
            total_bytes: text.len(),
        })
    }
}

fn read_result_field(
    mut file: fs::File,
    name: &str,
    window: TextWindow<'_>,
) -> io::Result<SpillRead> {
    struct ResultField<'a> {
        name: &'a str,
        window: TextWindow<'a>,
    }
    impl<'de> DeserializeSeed<'de> for ResultField<'_> {
        type Value = SpillRead;
        fn deserialize<D: serde::Deserializer<'de>>(self, input: D) -> Result<SpillRead, D::Error> {
            input.deserialize_map(self)
        }
    }
    impl<'de> Visitor<'de> for ResultField<'_> {
        type Value = SpillRead;
        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a tool result object")
        }
        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<SpillRead, M::Error> {
            let mut page = None;
            while let Some(key) = map.next_key::<String>()? {
                if key == self.name {
                    page = Some(map.next_value_seed(self.window)?);
                } else {
                    map.next_value::<IgnoredAny>()?;
                }
            }
            page.ok_or_else(|| {
                serde::de::Error::custom("spill snapshot has no requested text field")
            })
        }
    }

    fn decode<'de, R: serde_json::de::Read<'de>>(
        field: ResultField<'_>,
        mut input: serde_json::Deserializer<R>,
    ) -> io::Result<SpillRead> {
        let page = field.deserialize(&mut input)?;
        input.end()?;
        Ok(page)
    }

    // Normal capability results already fit this limit. Decode from a
    // contiguous buffer for those snapshots; larger copies stay streamed.
    let limit = crate::capabilities::MAX_CAPABILITY_RESULT_BYTES as u64;
    let size = file.metadata()?.len();
    let field = ResultField { name, window };
    if size <= limit {
        let mut bytes = vec![0; size as usize];
        file.read_exact(&mut bytes)?;
        if file.read(&mut [0])? == 0 {
            return decode(field, serde_json::Deserializer::from_slice(&bytes));
        }
        file.rewind()?;
    }
    decode(
        field,
        serde_json::Deserializer::from_reader(BufReader::new(file)),
    )
}

/// Bytes to keep around a requested cut so a 4-byte UTF-8 character is never split.
const UTF8_CHAR_SLACK: usize = 3;

fn read_aligned_window(
    file: &mut fs::File,
    total_bytes: usize,
    offset: usize,
    limit: usize,
) -> io::Result<(usize, String)> {
    let offset = offset.min(total_bytes);
    let back = offset.min(UTF8_CHAR_SLACK);
    let read_at = offset - back;
    let read_end = offset
        .saturating_add(limit)
        .saturating_add(UTF8_CHAR_SLACK)
        .min(total_bytes);
    let mut buf = vec![0u8; read_end - read_at];
    if !buf.is_empty() {
        file.seek(SeekFrom::Start(read_at as u64))?;
        file.read_exact(&mut buf)?;
    }
    let start_rel = floor_byte(&buf, offset - read_at);
    let end_limit = start_rel.saturating_add(limit).min(buf.len());
    let end_rel = ceil_byte(&buf, end_limit);
    let text = std::str::from_utf8(&buf[start_rel..end_rel]).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("spill copy is not valid UTF-8: {error}"),
        )
    })?;
    Ok((read_at + start_rel, text.to_owned()))
}

fn is_utf8_continuation(byte: u8) -> bool {
    byte & 0b1100_0000 == 0b1000_0000
}

/// Same cut as [`floor_bound`], over a byte slice that may begin mid-character.
fn floor_byte(bytes: &[u8], mut index: usize) -> usize {
    index = index.min(bytes.len());
    while index > 0 && index < bytes.len() && is_utf8_continuation(bytes[index]) {
        index -= 1;
    }
    index
}

/// Same cut as [`ceil_bound`], over a byte slice that may end mid-character.
fn ceil_byte(bytes: &[u8], mut index: usize) -> usize {
    index = index.min(bytes.len());
    while index < bytes.len() && is_utf8_continuation(bytes[index]) {
        index += 1;
    }
    index
}

struct ReadAddress<'a> {
    requested: &'a str,
    copy: &'a str,
    field: Option<&'a str>,
}

impl<'a> ReadAddress<'a> {
    fn parse(address: &'a str) -> io::Result<Self> {
        let (copy, field) = address
            .split_once('#')
            .map_or((address, None), |(copy, field)| (copy, Some(field)));
        let shaped = copy.strip_prefix(SPILL_PREFIX).is_some_and(|body| {
            let mut segments = body.split('/');
            let present = |segment: Option<&str>| segment.is_some_and(|part| !part.is_empty());
            let capability = segments.next();
            let tool = segments.next();
            let digest = segments.next();
            present(capability)
                && present(tool)
                && present(digest)
                && segments.next().is_none()
                && field.is_none_or(|field| {
                    tool == Some("result-data")
                        && crate::provider_runtime::tool_batch::SPILL_TEXT_FIELDS.contains(&field)
                })
        });
        if !shaped {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("not a spill address: {address}"),
            ));
        }
        Ok(Self {
            requested: address,
            copy,
            field,
        })
    }
}

#[cfg(unix)]
fn restrict(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

#[cfg(not(unix))]
fn restrict(_path: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn long_text() -> String {
        let mut text = String::new();
        for index in 0..400 {
            text.push_str(&format!(
                "line {index}: some tool output that keeps going\n"
            ));
        }
        text
    }

    fn scratch() -> PathBuf {
        std::env::temp_dir().join(format!(
            "gyro-spill-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ))
    }

    #[test]
    fn short_text_is_untouched() {
        let preview = preview("workspace-read", "read", "small payload");
        assert!(!preview.spilled());
        assert_eq!(preview.text, "small payload");
        assert_eq!(preview.elided_bytes(), 0);
    }

    #[test]
    fn long_text_keeps_head_and_tail_and_names_its_address() {
        let text = long_text();
        let preview = preview("workspace-read", "read", &text);
        assert!(preview.spilled());
        assert_eq!(preview.original_bytes, text.len());
        assert!(preview.kept_bytes < text.len());
        assert!(preview.elided_bytes() > 0);
        assert!(preview.text.starts_with("line 0:"));
        assert!(preview.text.contains("keeps going"));
        assert!(preview.text.contains(&preview.address));
        assert!(preview.text.len() < text.len());
    }

    #[test]
    fn address_is_stable_for_the_same_payload() {
        let text = long_text();
        let first = preview("workspace-read", "read", &text);
        let second = preview("workspace-read", "read", &text);
        assert_eq!(first.address, second.address);
        assert!(first.address.starts_with(SPILL_PREFIX));
        let different = preview("workspace-read", "read", &format!("{text}extra"));
        assert_ne!(first.address, different.address);
    }

    #[test]
    fn preview_never_splits_a_multibyte_character() {
        let text = "é".repeat(4_000);
        let preview = preview("workspace-read", "read", &text);
        assert!(preview.spilled());
        // The preview is a valid str by construction; the point is that slicing respected char
        // boundaries instead of panicking on a multi-byte character.
        assert!(preview.text.contains('é'));
        assert!(preview.text.contains(&preview.address));
        assert!(preview.kept_bytes < preview.original_bytes);
    }

    #[test]
    fn hint_points_at_a_narrow_reread() {
        let hint = retrieval_hint(&json!({"path": "src/lib.rs", "line": 10, "endLine": 40}));
        assert_eq!(
            hint.as_deref(),
            Some("re-read path=src/lib.rs line=10 endLine=40")
        );
        assert_eq!(
            retrieval_hint(&json!({"path": "src/lib.rs"})).as_deref(),
            Some("re-read path=src/lib.rs")
        );
        assert!(retrieval_hint(&json!({"summary": "no path"})).is_none());
    }

    #[test]
    fn store_round_trips_and_gc_keeps_the_newest() {
        let root = scratch();
        let store = SpillStore::new(&root);
        let text = long_text();
        let spill_address = address("workspace-read", "read", &text);
        let path = store.save(&spill_address, &text).expect("save spill");
        assert!(path.exists());
        assert_eq!(
            store.load(&spill_address).expect("load").as_deref(),
            Some(text.as_str())
        );
        assert!(store.load("spill://missing").expect("load").is_none());
        for index in 0..3 {
            let payload = format!("payload {index}");
            let other = address("workspace-read", "read", &payload);
            store.save(&other, &payload).expect("save spill");
        }
        let removed = store.gc(2).expect("gc");
        assert_eq!(removed, 2);
        assert_eq!(fs::read_dir(&root).expect("read dir").count(), 2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_preview_address_reads_the_whole_copy_back_in_windows() {
        let root = scratch();
        let store = SpillStore::new(&root);
        let text = long_text();
        let spill_address = address("workspace-read", "read", &text);
        store.save(&spill_address, &text).expect("save spill");

        let first = read_window_from(
            &store,
            ReadAddress::parse(&spill_address).unwrap(),
            0,
            1_024,
        )
        .expect("read")
        .expect("copy exists");
        assert_eq!(first.offset, 0);
        assert_eq!(first.total_bytes, text.len());
        assert!(first.truncated());
        assert!(text.starts_with(&first.text));

        let mut assembled = first.text.clone();
        let mut offset = first.next_offset().expect("more to read");
        while let Some(window) = read_window_from(
            &store,
            ReadAddress::parse(&spill_address).unwrap(),
            offset,
            1_024,
        )
        .expect("read")
        {
            assert!(!window.text.is_empty(), "a window must make progress");
            assembled.push_str(&window.text);
            match window.next_offset() {
                Some(next) => offset = next,
                None => break,
            }
        }
        assert_eq!(assembled, text);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_window_that_cuts_a_character_widens_to_the_boundary() {
        let root = scratch();
        let store = SpillStore::new(&root);
        let text = "é".repeat(64);
        let spill_address = address("workspace-read", "read", &text);
        store.save(&spill_address, &text).expect("save spill");

        // Three bytes in is the middle of the second `é`: the window must move to a boundary
        // rather than slice a character in half.
        let window = read_window_from(&store, ReadAddress::parse(&spill_address).unwrap(), 3, 4)
            .expect("read")
            .expect("copy exists");
        assert_eq!(window.offset, 2);
        assert_eq!(window.text, "éé");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_window_matches_the_full_copy_slice_without_reading_past_its_slack() {
        let root = scratch();
        let store = SpillStore::new(&root);
        let text = format!("a{}b{}c", "é".repeat(32), "🦀".repeat(32));
        let spill_address = address("workspace-read", "read", &text);
        store.save(&spill_address, &text).expect("save spill");
        let limits = [0, 1, 2, 3, 4, 7, 64, text.len()];
        for offset in 0..text.len() + 4 {
            for limit in limits {
                let window = read_window_from(
                    &store,
                    ReadAddress::parse(&spill_address).unwrap(),
                    offset,
                    limit,
                )
                .expect("read")
                .expect("copy exists");
                let start = floor_bound(&text, offset);
                let end = ceil_bound(&text, start.saturating_add(limit)).max(start);
                assert_eq!(window.offset, start, "offset {offset} limit {limit}");
                assert_eq!(
                    window.text,
                    text[start..end],
                    "offset {offset} limit {limit}"
                );
                assert_eq!(window.total_bytes, text.len());
                assert_eq!(window.truncated(), end < text.len());
            }
        }
        let empty = address("workspace-read", "read", "");
        store.save(&empty, "").expect("save empty");
        let window = read_window_from(&store, ReadAddress::parse(&empty).unwrap(), 0, 8)
            .expect("read")
            .expect("empty copy exists");
        assert_eq!(window.text, "");
        assert_eq!(window.total_bytes, 0);
        assert!(!window.truncated());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_missing_copy_is_absence_not_an_error() {
        let root = scratch();
        let store = SpillStore::new(&root);
        let spill_address = address("workspace-read", "read", &long_text());
        assert!(
            read_window_from(&store, ReadAddress::parse(&spill_address).unwrap(), 0, 64)
                .expect("read")
                .is_none()
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_read_that_names_something_other_than_a_spill_is_refused() {
        assert_eq!(
            read("src/lib.rs").expect_err("not a spill address").kind(),
            std::io::ErrorKind::InvalidInput
        );
        assert!(read("spill://only-two/parts").is_err());
        assert!(read("spill://a/b/").is_err());
        // A well-shaped address is not refused: absent is the store's answer, not an error.
        assert!(read(&format!("{SPILL_PREFIX}cap/tool/deadbeef00000000")).is_ok());
    }

    #[test]
    fn readback_says_where_the_next_window_starts() {
        let window = SpillRead {
            address: format!("{SPILL_PREFIX}cap/tool/deadbeef00000000"),
            text: "0123456789".into(),
            offset: 10,
            total_bytes: 40,
        };
        let rendered = window.render();
        assert!(rendered.starts_with(&format!(
            "{SPILL_PREFIX}cap/tool/deadbeef00000000 · bytes 20 of 40"
        )));
        assert!(rendered.contains("next offset=20"));
        assert!(rendered.ends_with("0123456789"));

        let complete = SpillRead {
            total_bytes: 20,
            ..window
        };
        assert_eq!(complete.next_offset(), None);
        let complete = complete.render();
        assert!(complete.contains("· complete"));
        assert!(!complete.contains("next offset"));
    }
    #[test]
    fn simultaneous_identical_spills_all_keep_a_readable_copy() {
        let dir = tempfile::tempdir().unwrap();
        let store = SpillStore::new(dir.path());
        let address = address("test", "data", "same evidence");
        std::thread::scope(|scope| {
            let handles = (0..8)
                .map(|_| scope.spawn(|| store.save(&address, "same evidence")))
                .collect::<Vec<_>>();
            for handle in handles {
                handle.join().unwrap().unwrap();
            }
        });
        assert_eq!(
            store.load(&address).unwrap().as_deref(),
            Some("same evidence")
        );
    }

    #[test]
    fn snapshot_fields_page_exact_decoded_text_within_the_current_session() {
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("data"));
        let owner = uuid::Uuid::new_v4();
        let text = "é🦀[\t\"x\"\u{0}\n]";
        let json = json!({
            "status":"failed",
            "stdout":text,
            "stderr":"Exact diagnostic",
            "other":{"nested":text.repeat(4)},
        })
        .to_string();
        let address = address("workspace-read-output", "result-data", &json);
        let field = format!("{address}#stdout");
        let _scope = SessionScope::start(&paths, owner);
        assert!(persist(&address, &json));
        for offset in 0..=text.len() + 1 {
            for limit in [0, 1, 4, 7, text.len()] {
                let page = read_scoped_window(&field, offset, limit).unwrap().unwrap();
                let start = floor_bound(text, offset);
                let end = ceil_bound(text, start.saturating_add(limit));
                assert_eq!(page.address, field);
                assert_eq!(page.offset, start);
                assert_eq!(page.total_bytes, text.len());
                assert_eq!(page.text, text[start..end]);
                assert_eq!(page.next_offset(), (end < text.len()).then_some(end));
                assert!(scoped_window_matches(&field, start, text.len(), &page.text));
            }
        }
        assert!(!scoped_window_matches(
            &field,
            0,
            text.len(),
            "altered text"
        ));
        assert_eq!(
            read_scoped_window(&format!("{address}#stderr"), 0, 100)
                .unwrap()
                .unwrap()
                .text,
            "Exact diagnostic"
        );
        assert_eq!(
            read_scoped_window(&format!("{address}#content"), 0, 100)
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );
        for invalid in [
            format!("{address}#other"),
            "spill://cap/tool/id#stdout".into(),
        ] {
            assert_eq!(
                read_scoped_window(&invalid, 0, 100).unwrap_err().kind(),
                io::ErrorKind::InvalidInput
            );
        }
        let large = serde_json::json!({
            "stdout":text,
            "other":"x".repeat(crate::capabilities::MAX_CAPABILITY_RESULT_BYTES),
        })
        .to_string();
        let large_address = super::address("workspace-read-output", "result-data", &large);
        assert!(persist(&large_address, &large));
        let recovered = read_scoped_window(&format!("{large_address}#stdout"), 0, 100)
            .unwrap()
            .unwrap();
        assert_eq!(recovered.text, text);

        let _other = SessionScope::start(&paths, uuid::Uuid::new_v4());
        assert!(read_scoped_window(&field, 0, 100).unwrap().is_none());
    }

    #[test]
    fn scoped_spills_require_context_and_isolate_identical_addresses() {
        let dir = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(dir.path().join("Gyro"));
        let first = uuid::Uuid::new_v4();
        let second = uuid::Uuid::new_v4();
        let text = "private workspace evidence";
        let address = address("workspace.read", "gyro_workspace_read", text);
        assert_eq!(
            read_scoped_window(&address, 0, 100).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        {
            let _first = SessionScope::start(&paths, first);
            assert!(persist(&address, text));
            assert_eq!(
                read_scoped_window(&address, 0, 100).unwrap().unwrap().text,
                text
            );
            {
                let _second = SessionScope::start(&paths, second);
                assert!(
                    read_scoped_window(&address, 0, 100).unwrap().is_none(),
                    "knowing an identical content address grants no access"
                );
                assert!(persist(&address, text));
                assert_eq!(
                    read_scoped_window(&address, 0, 100).unwrap().unwrap().text,
                    text
                );
            }
            assert_eq!(
                read_scoped_window(&address, 0, 100).unwrap().unwrap().text,
                text,
                "nested scope restored its caller"
            );
        }
        assert_eq!(
            read_scoped_window(&address, 0, 100).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        let _later_turn = SessionScope::start(&paths, first);
        assert_eq!(
            read_scoped_window(&address, 0, 100).unwrap().unwrap().text,
            text,
            "the same session can recover evidence on a later turn"
        );
    }

    #[test]
    fn scoped_spills_never_fall_back_to_legacy_copies() {
        let dir = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(dir.path().join("Gyro"));
        let address = address("workspace.read", "gyro_workspace_read", "legacy evidence");
        let legacy = SpillStore::new(paths.base_dir.join("spill"));
        legacy.save(&address, "legacy evidence").unwrap();
        let _scope = SessionScope::start(&paths, uuid::Uuid::new_v4());
        assert!(read_scoped_window(&address, 0, 100).unwrap().is_none());
        assert!(legacy.load(&address).unwrap().is_some());
    }

    #[test]
    fn scoped_spill_retention_is_independent_between_interleaved_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(dir.path().join("Gyro"));
        let first = uuid::Uuid::new_v4();
        let second = uuid::Uuid::new_v4();
        let _first = SessionScope::start(&paths, first);
        for batch in 0..12 {
            let text = format!("first-{batch}");
            assert!(persist(&address("test", "read", &text), &text));
            let _second = SessionScope::start(&paths, second);
            for item in 0..63 {
                let text = format!("second-{batch}-{item}");
                assert!(persist(&address("test", "read", &text), &text));
            }
        }
        let copies = fs::read_dir(session_root(&paths, second)).unwrap().count();
        assert_eq!(
            copies,
            SPILL_KEEP + (12 * 63 - 1) % SPILL_SWEEP_INTERVAL,
            "rebinding must preserve this session's write count"
        );
        assert_eq!(
            fs::read_dir(session_root(&paths, first)).unwrap().count(),
            12
        );
    }

    #[cfg(unix)]
    #[test]
    fn deleting_scoped_spills_does_not_follow_replaced_cache_parents() {
        let dir = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(dir.path().join("Gyro"));
        let outside = dir.path().join("outside");
        let session = uuid::Uuid::new_v4();
        let unrelated = outside.join(session.to_string());
        fs::create_dir_all(&unrelated).unwrap();
        fs::create_dir_all(paths.base_dir.join("spill")).unwrap();
        std::os::unix::fs::symlink(&outside, paths.base_dir.join("spill/sessions")).unwrap();
        assert_eq!(
            remove_session(&paths, session).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        assert!(unrelated.is_dir());
    }

    #[test]
    fn scoped_spills_bind_each_worker_and_restore_after_unwind() {
        let dir = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(dir.path().join("Gyro"));
        let first = uuid::Uuid::new_v4();
        let second = uuid::Uuid::new_v4();
        let address = address("workspace.read", "gyro_workspace_read", "first session");
        let _scope = SessionScope::start(&paths, first);
        assert!(persist(&address, "first session"));
        std::thread::scope(|threads| {
            threads
                .spawn(|| {
                    assert_eq!(
                        read_scoped_window(&address, 0, 100).unwrap_err().kind(),
                        io::ErrorKind::PermissionDenied
                    );
                    let _scope = SessionScope::start(&paths, second);
                    assert!(read_scoped_window(&address, 0, 100).unwrap().is_none());
                })
                .join()
                .unwrap();
            threads
                .spawn(|| {
                    let _scope = SessionScope::start(&paths, first);
                    assert_eq!(
                        read_scoped_window(&address, 0, 100).unwrap().unwrap().text,
                        "first session"
                    );
                })
                .join()
                .unwrap();
        });
        let result = std::panic::catch_unwind(|| {
            let _scope = SessionScope::start(&paths, second);
            panic!("injected worker failure");
        });
        assert!(result.is_err());
        assert_eq!(
            read_scoped_window(&address, 0, 100).unwrap().unwrap().text,
            "first session"
        );
    }
}
