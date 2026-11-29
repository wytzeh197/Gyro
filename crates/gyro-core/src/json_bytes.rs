use serde::Serialize;
use std::io::{self, Write};

/// Count the bytes of compact JSON without materializing it.
pub fn serialized_json_bytes<T: Serialize + ?Sized>(value: &T) -> serde_json::Result<usize> {
    let mut counter = ByteCounter::<false> {
        bytes: 0,
        limit: usize::MAX,
    };
    serde_json::to_writer(&mut counter, value)?;
    Ok(counter.bytes)
}

pub(crate) fn fits_json_byte_limit<T: Serialize + ?Sized>(
    value: &T,
    limit: usize,
) -> serde_json::Result<bool> {
    let mut counter = ByteCounter::<true> { bytes: 0, limit };
    match serde_json::to_writer(&mut counter, value) {
        Ok(()) => Ok(true),
        Err(_) if counter.bytes > limit => Ok(false),
        Err(error) => Err(error),
    }
}

struct ByteCounter<const BOUNDED: bool> {
    bytes: usize,
    limit: usize,
}

impl<const BOUNDED: bool> Write for ByteCounter<BOUNDED> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.write_all(buf)?;
        Ok(buf.len())
    }

    fn write_all(&mut self, buf: &[u8]) -> io::Result<()> {
        self.bytes += buf.len();
        if BOUNDED && self.bytes > self.limit {
            return Err(io::ErrorKind::WriteZero.into());
        }
        Ok(())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
