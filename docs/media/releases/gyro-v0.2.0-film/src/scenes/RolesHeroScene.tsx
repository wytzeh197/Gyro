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
  StudioCursor,
  type ProviderId,
} from "../ui/brand";
import {
  CameraRig,
  EASE_EXPO_OUT,
  EASE_PUNCH,
  EASE_WHIP,
  LightStudioBackdrop,
} from "../ui/camera";

type RoleBeat = {
  role: string;
  provider: ProviderId;
  model: string;
  tag: string;
  accent: string;
  accentSoft: string;
};

const ROLE_BEATS: RoleBeat[] = [
  {
    role: "Orchestrator",
    provider: "anthropic",
    model: "Claude Opus 5.5",
    tag: "High",
    accent: "#D95D39",
    accentSoft: "rgba(217, 93, 57, 0.12)",
  },
  {
    role: "Advisor",
    provider: "gemini",
    model: "Gemini 4 Neon",
    tag: "/advisor",
    accent: "#2056EE",
    accentSoft: "rgba(32, 86, 238, 0.12)",
  },
  {
    role: "Workers",
    provider: "openai",
    model: "GPT-6.2 Sol",
    tag: "Fast",
    accent: "#178A5B",
    accentSoft: "rgba(23, 138, 91, 0.12)",
  },
];

/**
 * Act 2 — Model Roles: Single Sculptural Hero Pill (180 frames / 6.0s)
 * Radically minimal: ONE oversized floating ceramic white pill tilted in 3D space.
 * Camera starts emerging from Act 1's pure white tile, tracks closely onto the pill,
 * and kicks with 3D perspective swings as the cursor flips across Orchestrator -> Advisor -> Workers.
 */
export const RolesHeroScene: React.FC = () => {
  const frame = useCurrentFrame();

  // White reveal curtain from Act 1 match-cut
  const whiteReveal = interpolate(frame, [0, 12], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  // Active role index: 0 (0..48), 1 (48..108), 2 (108..180)
  const beatIdx = frame < 48 ? 0 : frame < 108 ? 1 : 2;
  const active = ROLE_BEATS[beatIdx];

  // Camera zoom: emerge from 2.6x -> macro push 1.38x -> pull 1.08x on Advisor -> push 1.18x on Workers -> prep 0.94x for fan-out
  const zoom =
    frame < 24
      ? interpolate(frame, [0, 24], [2.45, 1.32], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : frame < 52
        ? interpolate(frame, [24, 48], [1.32, 1.44], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          })
        : frame < 110
          ? interpolate(frame, [48, 72, 108], [1.44, 1.06, 1.15], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_EXPO_OUT,
            })
          : frame < 156
            ? interpolate(frame, [108, 134], [1.15, 1.24], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
                easing: EASE_EXPO_OUT,
              })
            : interpolate(frame, [156, 180], [1.24, 0.92], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
                easing: EASE_WHIP,
              });

  // 3D perspective camera bank swings gracefully across each role beat
  const rotateY =
    frame < 48
      ? interpolate(frame, [0, 48], [-16, -11], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : frame < 108
        ? interpolate(frame, [48, 76, 108], [-11, 2, 6], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          })
        : frame < 156
          ? interpolate(frame, [108, 136], [6, 14], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_EXPO_OUT,
            })
          : interpolate(frame, [156, 180], [14, -22], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_WHIP,
            });

  const rotateX =
    frame < 156
      ? interpolate(frame, [0, 48, 108, 156], [12, 8, 6, 9], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      : interpolate(frame, [156, 180], [9, 14], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_WHIP,
        });

  const panX =
    frame < 48
      ? interpolate(frame, [0, 48], [130, 80], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : frame < 108
        ? interpolate(frame, [48, 76], [80, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          })
        : frame < 156
          ? interpolate(frame, [108, 136], [0, -76], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_EXPO_OUT,
            })
          : interpolate(frame, [156, 180], [-76, 0], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_WHIP,
            });

  // Micro 3D flip kick on each role change (frames 48 and 108)
  const flipStart = beatIdx === 1 ? 48 : beatIdx === 2 ? 108 : -100;
  const pillKickScale =
    beatIdx > 0
      ? interpolate(frame, [flipStart, flipStart + 6, flipStart + 20], [0.95, 1.045, 1.0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_PUNCH,
        })
      : 1;
  const contentSlideY =
    beatIdx > 0
      ? interpolate(frame, [flipStart, flipStart + 18], [26, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : 0;
  const contentOpacity =
    beatIdx > 0
      ? interpolate(frame, [flipStart, flipStart + 12], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      : 1;

  // Stylized cursor glides in and clicks pill at f46 and f106
  const cursorX = interpolate(
    frame,
    [16, 44, 80, 104, 138, 154],
    [1360, 1060, 1140, 1040, 1040, 1260],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_EXPO_OUT,
    },
  );
  const cursorY = interpolate(
    frame,
    [16, 44, 80, 104, 138, 154],
    [760, 586, 618, 584, 584, 720],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_EXPO_OUT,
    },
  );
  const cursorOpacity = interpolate(frame, [14, 24, 136, 152], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const click1 = interpolate(frame, [45, 62], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const click2 = interpolate(frame, [105, 122], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Exit blur as camera banks into Act 3
  const exitBlur = interpolate(frame, [162, 180], [0, 5], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      name="Model Roles Hero Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={panX}
        cobaltIntensity={beatIdx === 1 ? 0.14 : 0.08}
        coralIntensity={beatIdx === 0 ? 0.11 : 0.05}
      />

      <CameraRig
        zoom={zoom}
        panX={panX}
        rotateX={rotateX}
        rotateY={rotateY}
        blurPx={exitBlur}
      >
        <Interactive.Div
          name="Hero Role Stack"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 34,
          }}
        >
          {/* Single clean role title above the pill */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 18,
              opacity: interpolate(frame, [156, 174], [1, 0], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              }),
            }}
          >
            <span
              style={{
                fontFamily: FONT_MONO,
                fontSize: 20,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: active.accent,
                fontWeight: 500,
              }}
            >
              ROLE 0{beatIdx + 1}
            </span>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                backgroundColor: "rgba(16, 17, 20, 0.22)",
              }}
            />
            <span
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 52,
                fontWeight: 500,
                letterSpacing: "-0.036em",
                color: "#101114",
                translate: `0px ${(contentSlideY * 0.6).toFixed(1)}px`,
                opacity: contentOpacity,
              }}
            >
              {active.role}
            </span>
          </div>

          {/* ONE Oversized Tactile Ceramic White Pill */}
          <div
            style={{
              width: 860,
              height: 162,
              borderRadius: 36,
              backgroundColor: "#FFFFFF",
              border: `1.5px solid ${active.accent}42`,
              boxShadow: `0 2px 6px rgba(16, 17, 20, 0.05), 0 36px 84px -18px ${active.accent}36, 0 22px 46px -14px rgba(16, 17, 20, 0.11)`,
              padding: "0 44px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              scale: `${pillKickScale.toFixed(4)}`,
              position: "relative",
              overflow: "hidden",
            }}
          >
            {/* Subtle specular light sweep on every flip */}
            <div
              style={{
                position: "absolute",
                inset: -40,
                background: `linear-gradient(115deg, transparent 38%, ${active.accent}18 50%, transparent 62%)`,
                translate: `${interpolate(
                  frame,
                  [Math.max(0, flipStart), Math.max(24, flipStart + 26)],
                  [-680, 680],
                  { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: EASE_EXPO_OUT },
                ).toFixed(1)}px 0px`,
                pointerEvents: "none",
              }}
            />

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 26,
                translate: `0px ${contentSlideY.toFixed(1)}px`,
                opacity: contentOpacity,
              }}
            >
              <div
                style={{
                  width: 72,
                  height: 72,
                  borderRadius: 20,
                  backgroundColor: "#F6F6F8",
                  border: "1px solid rgba(16, 17, 20, 0.07)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <ProviderMark
                  provider={active.provider}
                  size={40}
                  lightSurface
                />
              </div>

              <div
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 54,
                  fontWeight: 500,
                  letterSpacing: "-0.038em",
                  color: "#101114",
                }}
              >
                {active.model}
              </div>
            </div>

            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 24,
                fontWeight: 500,
                color: active.accent,
                backgroundColor: active.accentSoft,
                padding: "12px 24px",
                borderRadius: 999,
                translate: `0px ${contentSlideY.toFixed(1)}px`,
                opacity: contentOpacity,
              }}
            >
              {active.tag}
            </div>
          </div>

          {/* Subtle role indicator dots */}
          <div
            style={{
              display: "flex",
              gap: 10,
              opacity: interpolate(frame, [156, 174], [1, 0], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              }),
            }}
          >
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                style={{
                  width: i === beatIdx ? 34 : 9,
                  height: 9,
                  borderRadius: 999,
                  backgroundColor:
                    i === beatIdx ? active.accent : "rgba(16, 17, 20, 0.14)",
                }}
              />
            ))}
          </div>
        </Interactive.Div>
      </CameraRig>

      <StudioCursor
        x={cursorX}
        y={cursorY}
        opacity={cursorOpacity}
        clickProgress={frame < 80 ? click1 : click2}
      />

      {whiteReveal > 0.01 && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            backgroundColor: "#FFFFFF",
            opacity: whiteReveal,
            pointerEvents: "none",
          }}
        />
      )}
    </AbsoluteFill>
  );
};
