//! Byte sizing for provider messages.
use serde_json::Value;

pub use crate::json_bytes::serialized_json_bytes;

/// Compact JSON length of one message.
///
/// Callers only need the size, often of a multi-megabyte tool result. Formatting
/// the value to a `String` just to read `.len()` copied that result and dropped
/// it. The writer counts the same bytes and keeps none of them.
pub fn message_bytes(message: &Value) -> usize {
    // Keep the original fallback for Value serialization.
    serialized_json_bytes(message).unwrap_or_else(|_| message.to_string().len())
}

pub fn total_bytes(messages: &[Value]) -> usize {
    messages.iter().map(message_bytes).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn message_bytes_match_the_compact_json_length() {
        for message in [
            json!("plain"),
            json!({"k": "quote \" and emoji 🦀\n"}),
            json!([1, null, true, "a\nb"]),
            json!({ "role": "tool", "content": "x".repeat(50_000) }),
        ] {
            assert_eq!(message_bytes(&message), message.to_string().len());
        }
    }
}
