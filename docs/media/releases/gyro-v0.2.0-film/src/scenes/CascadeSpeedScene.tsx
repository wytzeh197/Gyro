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
  FONT_TEXT,
  ProviderMark,
  type ProviderId,
} from "../ui/brand";
import {
  CameraRig,
  EASE_EXPO_OUT,
  EASE_PUNCH,
  EASE_WHIP,
  LightStudioBackdrop,
} from "../ui/camera";

const BLADES: Array<{ provider: ProviderId; label: string; pct: number }> = [
  { provider: "anthropic", label: "Opus 5.5", pct: 82 },
  { provider: "openai", label: "GPT-6.2 Sol", pct: 68 },
  { provider: "gemini", label: "Gemini 4 Neon", pct: 91 },
  { provider: "anthropic", label: "Fable 5.2", pct: 60 },
  { provider: "openai", label: "GPT-6.2 Astra", pct: 74 },
  { provider: "ollama", label: "Qwen 3 Local", pct: 55 },
  { provider: "gemini", label: "Gemini 4 Carbon", pct: 79 },
  { provider: "xai", label: "Grok Build", pct: 64 },
  { provider: "deepseek", label: "DeepSeek R2", pct: 72 },
  { provider: "anthropic", label: "Opus 5.5", pct: 86 },
];

/**
 * Act 3 — 10-Blade 3D Cascade & Colossal Macro Speed Proof (180 frames / 6.0s)
 * 0..86   : The single card from Act 2 fans open into 10 sleek white glass blades
 *           cascading diagonally in 3D space as the camera performs a sweeping fly-by.
 * 86..128 : Whip-cut to colossal macro numeral '10' (zoom 2.8 -> 1.0) + 'concurrent agents.'
 * 128..166: Vertical kinetic slot-snap punches '26 ms' (emerald highlight) + 'first visible reply.'
 * 164..180: High-velocity whip-pan right carrying seamlessly into Act 4.
 */
export const CascadeSpeedScene: React.FC = () => {
  const frame = useCurrentFrame();

  const inPart1 = frame < 88;
  const inSpeedSnap = frame >= 130;

  // Part 1: Fan-out progress (0 -> 1 over frames 0..32)
  const fanOut = interpolate(frame, [0, 34], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  // Part 1 sweeping orbital camera
  const p1Zoom =
    frame < 74
      ? interpolate(frame, [0, 74], [0.94, 1.24], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : interpolate(frame, [74, 88], [1.24, 2.2], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_WHIP,
        });

  const p1RotateY = interpolate(frame, [0, 88], [-22, 14], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });
  const p1RotateX = interpolate(frame, [0, 88], [14, 6], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const p1PanX = interpolate(frame, [0, 88], [180, -210], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });
  const p1Blur = interpolate(frame, [74, 88], [0, 10], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Part 2: Colossal macro '10' -> vertical snap '26 ms' -> whip-pan right out
  const p2Zoom = !inSpeedSnap
    ? interpolate(frame, [88, 118], [2.75, 1.0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_EXPO_OUT,
      })
    : interpolate(frame, [130, 148], [1.18, 1.0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_PUNCH,
      });

  const p2PanX =
    frame < 162
      ? !inSpeedSnap
        ? interpolate(frame, [88, 118], [220, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          })
        : 0
      : interpolate(frame, [162, 180], [0, -1960], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_WHIP,
        });

  const p2Blur =
    frame < 100
      ? interpolate(frame, [88, 100], [8, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      : interpolate(frame, [164, 178], [0, 18], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });

  const snapSlideY = interpolate(frame, [130, 148], [96, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  return (
    <AbsoluteFill
      name="Cascade and Speed Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={inPart1 ? p1PanX : p2PanX}
        cobaltIntensity={inSpeedSnap ? 0.05 : 0.11}
        coralIntensity={0.04}
      />

      {inPart1 ? (
        <CameraRig
          zoom={p1Zoom}
          panX={p1PanX}
          rotateX={p1RotateX}
          rotateY={p1RotateY}
          blurPx={p1Blur}
        >
          <div
            style={{
              position: "relative",
              width: 900,
              height: 540,
              transformStyle: "preserve-3d",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {BLADES.map((blade, idx) => {
              const rel = idx - 4.5; // -4.5 .. +4.5
              const dx = rel * 102 * fanOut;
              const dy = rel * 44 * fanOut;
              const dz = -Math.abs(rel) * 32 * fanOut;
              const fill = Math.min(97, blade.pct + frame * 0.22);

              return (
                <div
                  key={idx}
                  style={{
                    position: "absolute",
                    width: 490,
                    height: 92,
                    borderRadius: 24,
                    backgroundColor: "rgba(255, 255, 255, 0.94)",
                    border: "1px solid rgba(16, 17, 20, 0.08)",
                    boxShadow:
                      "0 2px 6px rgba(16, 17, 20, 0.04), 0 22px 48px -12px rgba(16, 17, 20, 0.12)",
                    padding: "0 28px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, ${dz.toFixed(1)}px)`,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                    <div
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        backgroundColor: "#178A5B",
                        boxShadow: "0 0 10px rgba(23, 138, 91, 0.55)",
                      }}
                    />
                    <ProviderMark provider={blade.provider} size={26} lightSurface />
                    <span
                      style={{
                        fontFamily: FONT_TEXT,
                        fontSize: 24,
                        fontWeight: 500,
                        color: "#101114",
                        letterSpacing: "-0.02em",
                      }}
                    >
                      {blade.label}
                    </span>
                  </div>

                  <div
                    style={{
                      width: 130,
                      height: 8,
                      borderRadius: 999,
                      backgroundColor: "rgba(16, 17, 20, 0.07)",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${fill.toFixed(1)}%`,
                        height: "100%",
                        borderRadius: 999,
                        background:
                          "linear-gradient(90deg, #2056EE 0%, #178A5B 100%)",
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </CameraRig>
      ) : (
        <CameraRig zoom={p2Zoom} panX={p2PanX} blurPx={p2Blur}>
          {!inSpeedSnap ? (
            <Interactive.Div
              name="Ten Concurrent Hero"
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 42,
              }}
            >
              <div
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 340,
                  fontWeight: 500,
                  letterSpacing: "-0.065em",
                  color: "#101114",
                  lineHeight: 0.85,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                10
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div
                  style={{
                    fontFamily: FONT_DISPLAY,
                    fontSize: 92,
                    fontWeight: 500,
                    letterSpacing: "-0.045em",
                    color: "#101114",
                    lineHeight: 1.0,
                  }}
                >
                  concurrent
                  <br />
                  agents.
                </div>
                <div
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: 22,
                    color: "#2056EE",
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                  }}
                >
                  −26.9% APP CPU
                </div>
              </div>
            </Interactive.Div>
          ) : (
            <Interactive.Div
              name="26ms Latency Hero"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 20,
                translate: `0px ${snapSlideY.toFixed(1)}px`,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  gap: 14,
                }}
              >
                <span
                  style={{
                    fontFamily: FONT_DISPLAY,
                    fontSize: 310,
                    fontWeight: 500,
                    letterSpacing: "-0.065em",
                    color: "#101114",
                    lineHeight: 0.88,
                  }}
                >
                  26
                </span>
                <span
                  style={{
                    fontFamily: FONT_DISPLAY,
                    fontSize: 136,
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
                  fontSize: 46,
                  fontWeight: 400,
                  letterSpacing: "-0.025em",
                  color: "#52525B",
                }}
              >
                first visible reply · Apple Silicon
              </div>
            </Interactive.Div>
          )}
        </CameraRig>
      )}
    </AbsoluteFill>
  );
};
