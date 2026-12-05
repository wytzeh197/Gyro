import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import {
  FONT_DISPLAY,
  FONT_MONO,
  ProviderMark,
  type ProviderId,
} from "../ui/brand";
import {
  CameraRig,
  EASE_EXPO_OUT,
  EASE_SMOOTH,
  LightStudioBackdrop,
} from "../ui/camera";

const PROVIDERS: Array<{ id: ProviderId; name: string }> = [
  { id: "anthropic", name: "Claude" },
  { id: "openai", name: "Codex" },
  { id: "gemini", name: "Gemini" },
  { id: "ollama", name: "Ollama" },
  { id: "xai", name: "Grok" },
  { id: "deepseek", name: "DeepSeek" },
];

/**
 * Act 4 — Ten Concurrent Agents & 26ms Native Speed (135 frames / 4.5s)
 * Two calm, dead-center, razor-legible beats (2.25s each) with gentle continuous cinema drift.
 * 0..68   : Colossal centered "10" + "concurrent agents" + clean centered provider row.
 * 68..135 : Smooth vertical morph into centered "26 ms" + "first visible reply · -26.9% App CPU".
 */
export const V3SpeedScene: React.FC = () => {
  const frame = useCurrentFrame();

  const isBeat2 = frame >= 68;
  const local = isBeat2 ? frame - 68 : frame;

  const zoom = !isBeat2
    ? interpolate(frame, [0, 26, 68], [1.24, 1.0, 1.035], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_EXPO_OUT,
      })
    : interpolate(local, [0, 24, 67], [1.18, 1.0, 1.035], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_EXPO_OUT,
      });

  const beat1Opacity = interpolate(frame, [0, 14, 56, 68], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const beat2Opacity = interpolate(frame, [68, 82, 122, 135], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const beat2SlideY = interpolate(frame, [68, 86], [36, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  return (
    <AbsoluteFill
      name="V3 Speed Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        cobaltIntensity={isBeat2 ? 0.06 : 0.11}
        coralIntensity={0.04}
      />

      <CameraRig zoom={zoom}>
        {!isBeat2 ? (
          <Interactive.Div
            name="Ten Concurrent Centered"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 42,
              opacity: beat1Opacity,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "center",
                gap: 34,
              }}
            >
              <span
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 280,
                  fontWeight: 500,
                  letterSpacing: "-0.065em",
                  color: "#101114",
                  lineHeight: 0.86,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                10
              </span>
              <span
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 88,
                  fontWeight: 500,
                  letterSpacing: "-0.044em",
                  color: "#101114",
                  lineHeight: 1.0,
                }}
              >
                concurrent agents.
              </span>
            </div>

            {/* Clean centered provider bar */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 14,
                padding: "14px 22px",
                borderRadius: 999,
                backgroundColor: "#FFFFFF",
                border: "1px solid rgba(16, 17, 20, 0.08)",
                boxShadow:
                  "0 2px 6px rgba(16, 17, 20, 0.04), 0 18px 40px -14px rgba(16, 17, 20, 0.09)",
              }}
            >
              {PROVIDERS.map((p) => (
                <div
                  key={p.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 9,
                    padding: "6px 14px",
                    borderRadius: 999,
                    backgroundColor: "#F6F6F8",
                  }}
                >
                  <ProviderMark provider={p.id} size={20} lightSurface />
                  <span
                    style={{
                      fontFamily: FONT_DISPLAY,
                      fontSize: 19,
                      fontWeight: 500,
                      color: "#101114",
                    }}
                  >
                    {p.name}
                  </span>
                </div>
              ))}
            </div>
          </Interactive.Div>
        ) : (
          <Interactive.Div
            name="26ms Native Speed Centered"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 24,
              opacity: beat2Opacity,
              translate: `0px ${beat2SlideY.toFixed(1)}px`,
            }}
          >
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 19,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "#178A5B",
                fontWeight: 500,
              }}
            >
              MEASURED ON APPLE SILICON · 10 STREAMS
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "center",
                gap: 14,
              }}
            >
              <span
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 280,
                  fontWeight: 500,
                  letterSpacing: "-0.065em",
                  color: "#101114",
                  lineHeight: 0.88,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                26
              </span>
              <span
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 124,
                  fontWeight: 500,
                  letterSpacing: "-0.04em",
                  color: "#178A5B",
                  lineHeight: 0.9,
                }}
              >
                ms
              </span>
            </div>

            <div
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 40,
                fontWeight: 400,
                letterSpacing: "-0.024em",
                color: "#52525B",
              }}
            >
              first visible reply · 26.9% lower app CPU
            </div>
          </Interactive.Div>
        )}
      </CameraRig>
    </AbsoluteFill>
  );
};
