import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  spring,
  useVideoConfig,
} from "remotion";
import { FONT_DISPLAY, FONT_MONO, GyroMark } from "../ui/brand";
import {
  CinemaCamera,
  EASE_DECISIVE,
  EASE_EXIT,
  EASE_GLIDE_IN,
  EASE_GLIDE_OUT,
  MinimalCursor,
  WarmLightCanvas,
  usePacedFrame,
} from "../ui/v5Stage";

type ExistingArtifactRow = {
  title: string;
  badge: string;
  rev: string;
  chat: string;
  time: string;
  kind: "markdown" | "table" | "html" | "code" | "diagram";
  pinned?: boolean;
};

const EXISTING_ROWS: ExistingArtifactRow[] = [
  {
    title: "Release Notes 0.2.0",
    badge: "Document",
    rev: "v3",
    chat: "v0.2.0 launch",
    time: "14m",
    kind: "markdown",
    pinned: true,
  },
  {
    title: "Launch Pricing UI",
    badge: "Prototype",
    rev: "v2",
    chat: "Landing page",
    time: "1h",
    kind: "html",
  },
  {
    title: "Latency Benchmark",
    badge: "Table",
    rev: "v4",
    chat: "Perf audit",
    time: "3h",
    kind: "table",
  },
  {
    title: "Advisor Routing Spec",
    badge: "Document",
    rev: "v2",
    chat: "Model roles",
    time: "1d",
    kind: "markdown",
  },
  {
    title: "Retry Backoff Helper",
    badge: "Code",
    rev: "v1",
    chat: "Sync queue",
    time: "2d",
    kind: "code",
  },
];

// Clean minimal vector icons matching Gyro's real lucide iconography
const LayersIcon: React.FC<{ size?: number; color?: string }> = ({
  size = 16,
  color = "currentColor",
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <polygon points="12 2 2 7 12 12 22 7 12 2" />
    <polyline points="2 17 12 22 22 17" />
    <polyline points="2 12 12 17 22 12" />
  </svg>
);

const PinIcon: React.FC<{ size?: number; color?: string; filled?: boolean }> = ({
  size = 14,
  color = "currentColor",
  filled = false,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? color : "none"} stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 17v5" />
    <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
  </svg>
);

const KindIcon: React.FC<{ kind: ExistingArtifactRow["kind"]; color?: string }> = ({
  kind,
  color = "#6E6E73",
}) => {
  if (kind === "diagram") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="16" y="16" width="6" height="6" rx="1" />
        <rect x="2" y="16" width="6" height="6" rx="1" />
        <rect x="9" y="2" width="6" height="6" rx="1" />
        <path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" />
        <path d="M12 12V8" />
      </svg>
    );
  }
  if (kind === "html") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <path d="M2 12h20" />
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
      </svg>
    );
  }
  if (kind === "table") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <path d="M3 9h18" />
        <path d="M3 15h18" />
        <path d="M9 3v18" />
      </svg>
    );
  }
  if (kind === "code") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="16 18 22 12 16 6" />
        <polyline points="8 6 2 12 8 18" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
    </svg>
  );
};

/**
 * Scene 4 — Artifacts 4-Beat Storyboard + Option 2 "Fly-In & Stack" Real Gyro App UI
 * (0:17 - 0:25 | from 1020, 506f @ 60fps)
 * 1. Beat 1 (f0..86):    "• Artifacts" editorial title beat
 * 2. Beat 2 (f76..212):  Gyro Thread chat creating "Sync Architecture" artifact live
 * 3. Beat 3 (f212..268): Cursor clicks "Save" -> "Saving..." -> "✓ Saved"
 * 4. Beat 4 (f256..506): Real Gyro macOS Artifacts Page emerges in macro 3D; saved card physically
 *    flies & shrinks into Slot #1 as existing rows ripple down (11 -> 12 items), camera pulls back
 *    wide to show the full real app, cursor clicks the real Pin icon + glossy sheen sweeps across!
 */
export const V5ArtifactsScene: React.FC<{ standalone?: boolean }> = ({
  standalone = true,
}) => {
  const frame = usePacedFrame();
  const { fps } = useVideoConfig();

  // Gyro shipping light-mode design tokens (from packages/ui/src/theme/presets.ts)
  const GYRO_BLUE = "#315BCA";
  const GYRO_BLUE_SOFT = "rgba(49, 91, 202, 0.10)";
  const GYRO_GREEN = "#20764D";
  const GYRO_INK = "#202020";

  // Scene enter/exit envelope
  const enterOpacity = interpolate(frame, [6, 20], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });
  const exitOpacity = interpolate(frame, [474, 494], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });
  const sceneOpacity = enterOpacity * exitOpacity;

  // =========================================================================
  // BEAT 1: "Artifacts" Editorial Title (f0..88)
  // =========================================================================
  const titleEnter = spring({
    frame: Math.max(0, frame - 8),
    fps,
    config: { mass: 0.95, stiffness: 210, damping: 26 },
  });
  const titleExit = interpolate(frame, [66, 86], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });
  const titleOpacity =
    interpolate(frame, [6, 22], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_GLIDE_IN,
    }) *
    (1 - titleExit);
  const titleX =
    interpolate(frame, [6, 30], [520, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_GLIDE_IN,
    }) -
    titleExit * 420;
  const titleScale = (0.94 + 0.06 * titleEnter) * (1 - 0.08 * titleExit);
  const titleBlur =
    interpolate(frame, [6, 24], [8, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }) +
    titleExit * 10;

  // =========================================================================
  // BEAT 2 & 3: Chat Creating an Artifact -> Saving Artifact (f76..278)
  // =========================================================================
  const chatIn = spring({
    frame: Math.max(0, frame - 78),
    fps,
    config: { mass: 1.0, stiffness: 185, damping: 26 },
  });
  const chatEnterX = interpolate(frame, [76, 110], [780, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });
  const chatExitProgress = interpolate(frame, [252, 276], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });
  const chatOpacity =
    interpolate(frame, [76, 94], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }) *
    (1 - chatExitProgress);
  const chatBlur =
    interpolate(frame, [76, 96], [7, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }) +
    chatExitProgress * 9;

  const promptSpring = spring({
    frame: Math.max(0, frame - 88),
    fps,
    config: { mass: 0.9, stiffness: 225, damping: 26 },
  });
  const agentRowOpacity = interpolate(frame, [104, 118], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const artifactCardSpring = spring({
    frame: Math.max(0, frame - 122),
    fps,
    config: { mass: 1.0, stiffness: 215, damping: 25 },
  });
  const artifactCreated = frame >= 122;

  const buildProgress = interpolate(frame, [122, 158], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  // Beat 3: Cursor #1 clicks "Save" at f212 -> "Saving..." (f214..236) -> "✓ Saved" (f236+)
  const SAVE_CLICK = 212;
  const isSaving = frame >= SAVE_CLICK + 2 && frame < 236;
  const isSaved = frame >= 236;
  const saveBarProgress = interpolate(frame, [SAVE_CLICK + 2, 236], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });
  const savedSpring = spring({
    frame: Math.max(0, frame - 236),
    fps,
    config: { mass: 0.9, stiffness: 270, damping: 25 },
  });
  const savedPulse =
    frame >= 236 && frame <= 264
      ? interpolate(frame, [236, 264], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : 1;

  // =========================================================================
  // BEAT 4: OPTION 2 "FLY-IN & STACK" + REAL GYRO ARTIFACTS APP (f256..506)
  // =========================================================================
  const appOpacity = interpolate(frame, [258, 278], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });
  const appBlur = interpolate(frame, [258, 280], [7, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });

  // Physical Fly-In Card shrinking from center-right down into Slot #1 of the real list (f262..298)
  const DOCK_FRAME = 296;
  const flyProgress = interpolate(frame, [260, DOCK_FRAME], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });
  const showFlyingCard = frame >= 260 && frame < DOCK_FRAME;
  const docked = frame >= DOCK_FRAME;

  // Existing rows ripple smoothly downward as the new artifact flies into Slot #1 (f274..308)
  const dockSpring = spring({
    frame: Math.max(0, frame - DOCK_FRAME),
    fps,
    config: { mass: 0.9, stiffness: 245, damping: 24 },
  });
  const slot1Glow =
    frame >= DOCK_FRAME && frame <= DOCK_FRAME + 48
      ? interpolate(frame, [DOCK_FRAME, DOCK_FRAME + 10, DOCK_FRAME + 48], [0, 1, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      : 0;

  // Inspector detail fades smoothly in right as Sync Architecture docks into Slot #1
  const detailReveal = spring({
    frame: Math.max(0, frame - (DOCK_FRAME - 4)),
    fps,
    config: { mass: 1.0, stiffness: 195, damping: 26 },
  });

  // Second Tactile Click: Cursor clicks the real Pin icon button in the inspector toolbar at f364!
  const PIN_CLICK = 364;
  const isPinned = frame >= PIN_CLICK + 2;
  const pinSpring = spring({
    frame: Math.max(0, frame - (PIN_CLICK + 2)),
    fps,
    config: { mass: 0.85, stiffness: 280, damping: 24 },
  });
  const pinPulse =
    frame >= PIN_CLICK + 2 && frame <= PIN_CLICK + 36
      ? interpolate(frame, [PIN_CLICK + 2, PIN_CLICK + 36], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : 1;

  // Glossy diagonal light sheen sweeping smoothly across the real macOS app window after Pin click
  const windowSheenX = interpolate(frame, [364, 452], [-1100, 1750], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  // =========================================================================
  // CONTINUOUS CINEMA CAMERA ACROSS ALL 4 BEATS (Macro Fly-In -> Full Real App)
  // =========================================================================
  const camZoom =
    frame < 258
      ? interpolate(
          frame,
          [0, 30, 80, 126, 212, 258],
          [1.14, 1.02, 0.98, 1.04, 1.12, 1.16],
          {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          },
        )
      : frame < 458
        ? interpolate(frame, [258, 302, 356, 458], [1.28, 1.24, 0.96, 0.945], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          })
        : interpolate(frame, [458, 506], [0.945, 0.76], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_GLIDE_OUT,
          });

  const camPanX =
    frame < 258
      ? interpolate(frame, [0, 80, 155, 258], [0, 0, -14, -24], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(frame, [258, 304, 356], [235, 215, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        });

  const camPanY =
    frame < 258
      ? interpolate(frame, [0, 126, 212, 258], [0, 0, -12, -16], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : frame < 458
        ? interpolate(frame, [258, 304, 356], [56, 48, 0], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          })
        : interpolate(frame, [458, 506], [0, 265], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_GLIDE_OUT,
          });

  const camRotateX =
    frame < 258
      ? interpolate(frame, [0, 80, 145, 212, 258], [3.0, 0, 3.2, 2.0, 3.8], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : frame < 458
        ? interpolate(frame, [258, 304, 356], [6.5, 5.2, 1.2], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          })
        : interpolate(frame, [458, 506], [1.2, 8.5], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_GLIDE_OUT,
          });

  const camRotateY =
    frame < 258
      ? interpolate(frame, [0, 80, 145, 212, 258], [4.0, 0, -3.5, 0, 2.0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(frame, [258, 304, 356], [-7.5, -6.2, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        });

  const exitBlur = interpolate(frame, [464, 506], [0, 9.5], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_OUT,
  });

  // =========================================================================
  // TACTILE CURSOR: Click #1 on "Save" (f212) -> fades -> Click #2 on real "Pin" (f364)
  // =========================================================================
  const isPhase2Cursor = frame >= 316;
  const cursorOpacity = isPhase2Cursor
    ? interpolate(frame, [322, 336, 412, 430], [0, 1, 1, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      })
    : interpolate(frame, [172, 186, 242, 256], [0, 1, 1, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });

  const cursorX = isPhase2Cursor
    ? interpolate(frame, [322, 360, 392, 430], [1260, 1528, 1544, 1680], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_DECISIVE,
      })
    : interpolate(frame, [172, 208, 238, 256], [1120, 1326, 1344, 1450], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_DECISIVE,
      });

  const cursorY = isPhase2Cursor
    ? interpolate(frame, [322, 360, 392, 430], [560, 358, 368, 460], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_DECISIVE,
      })
    : interpolate(frame, [172, 208, 238, 256], [720, 502, 512, 590], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_DECISIVE,
      });

  const clickProgress = isPhase2Cursor
    ? interpolate(frame, [PIN_CLICK - 2, PIN_CLICK + 26], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      })
    : interpolate(frame, [SAVE_CLICK - 2, SAVE_CLICK + 26], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });

  return (
    <AbsoluteFill
      name="Artifacts — Fly-In & Real App UI"
      style={{
        backgroundColor: standalone ? "#F8F8F6" : "transparent",
        overflow: "hidden",
      }}
    >
      {standalone && (
        <WarmLightCanvas
          phaseOffset={1020}
          coolStrength={0.11}
          warmStrength={0.1}
          parallaxX={camPanX}
          parallaxY={camPanY}
        />
      )}

      <CinemaCamera
        zoom={camZoom}
        panX={camPanX}
        panY={camPanY}
        rotateX={camRotateX}
        rotateY={camRotateY}
        blurPx={exitBlur}
        opacity={sceneOpacity}
        driftPhase={1020}
        driftAmount={0.85}
      >
        {/* =============================================================== */}
        {/* BEAT 1: "• Artifacts" Editorial Title                           */}
        {/* =============================================================== */}
        {titleOpacity > 0.005 && (
          <Interactive.Div
            name="Artifacts Title Beat"
            style={{
              position: "absolute",
              display: "flex",
              alignItems: "center",
              gap: 24,
              opacity: titleOpacity,
              translate: `${titleX.toFixed(1)}px 0px`,
              scale: `${titleScale.toFixed(4)}`,
              filter:
                titleBlur > 0.1 ? `blur(${titleBlur.toFixed(2)}px)` : undefined,
            }}
          >
            <div
              style={{
                width: 18,
                height: 18,
                borderRadius: "50%",
                backgroundColor: GYRO_BLUE,
                boxShadow: "0 0 24px rgba(49, 91, 202, 0.42)",
              }}
            />
            <span
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 130,
                fontWeight: 600,
                letterSpacing: "-0.052em",
                color: "#111111",
                lineHeight: 1,
              }}
            >
              Artifacts
            </span>
          </Interactive.Div>
        )}

        {/* =============================================================== */}
        {/* BEAT 2 & 3: Chat Creating an Artifact -> Saving Artifact        */}
        {/* =============================================================== */}
        {chatOpacity > 0.005 && (
          <Interactive.Div
            name="Chat Creating Artifact Card"
            style={{
              position: "absolute",
              width: 960,
              height: 520,
              borderRadius: 28,
              backgroundColor: "#FFFFFF",
              border: isSaved
                ? "1.5px solid rgba(32, 118, 77, 0.30)"
                : "1px solid rgba(32, 32, 32, 0.09)",
              boxShadow:
                "0 2px 5px rgba(17, 17, 17, 0.04), 0 36px 96px -22px rgba(17, 17, 17, 0.16), inset 0 1px 0 rgba(255, 255, 255, 1)",
              padding: "30px 36px 32px",
              display: "flex",
              flexDirection: "column",
              gap: 22,
              opacity: chatOpacity,
              translate: `${(chatEnterX - chatExitProgress * 180).toFixed(1)}px ${(chatExitProgress * -40).toFixed(1)}px`,
              scale: `${((0.95 + 0.05 * chatIn) * (1 - 0.08 * chatExitProgress)).toFixed(4)}`,
              filter:
                chatBlur > 0.1 ? `blur(${chatBlur.toFixed(2)}px)` : undefined,
            }}
          >
            {/* Minimal Chat Header */}
            <div
              style={{
                height: 28,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <GyroMark size={18} color={GYRO_INK} />
                <span
                  style={{
                    fontFamily: FONT_DISPLAY,
                    fontSize: 15,
                    fontWeight: 600,
                    letterSpacing: "-0.015em",
                    color: GYRO_INK,
                  }}
                >
                  Sync pipeline
                </span>
              </div>
              <span
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 12.5,
                  color: "#8A8A8E",
                }}
              >
                Claude Opus 5.5
              </span>
            </div>

            {/* User Prompt Pill */}
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                opacity: Math.min(1, promptSpring * 1.4),
                translate: `0px ${((1 - promptSpring) * 14).toFixed(1)}px`,
              }}
            >
              <div
                style={{
                  height: 48,
                  padding: "0 22px",
                  borderRadius: 999,
                  backgroundColor: "#F4F3F0",
                  border: "1px solid rgba(32, 32, 32, 0.07)",
                  display: "flex",
                  alignItems: "center",
                  fontFamily: FONT_DISPLAY,
                  fontSize: 18,
                  fontWeight: 500,
                  letterSpacing: "-0.02em",
                  color: GYRO_INK,
                }}
              >
                Map our local-first sync pipeline as an artifact.
              </div>
            </div>

            {/* Agent Creating Status Line */}
            <div
              style={{
                height: 24,
                display: "flex",
                alignItems: "center",
                gap: 10,
                opacity: agentRowOpacity,
              }}
            >
              <div
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  backgroundColor: isSaved ? GYRO_GREEN : GYRO_BLUE,
                }}
              />
              <span
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 16,
                  fontWeight: 500,
                  color: "#52525B",
                }}
              >
                {isSaved
                  ? "Saved Sync Architecture to Workspace Artifacts."
                  : buildProgress < 0.95
                    ? "Creating Sync Architecture artifact…"
                    : "Created Sync Architecture artifact."}
              </span>
            </div>

            {/* Embedded Artifact Card Created Live Inside Chat */}
            {artifactCreated && (
              <div
                style={{
                  flex: 1,
                  borderRadius: 20,
                  backgroundColor: "#F9F8F7",
                  border: isSaved
                    ? "1.5px solid rgba(32, 118, 77, 0.36)"
                    : isSaving
                      ? "1.5px solid rgba(49, 91, 202, 0.42)"
                      : "1px solid rgba(32, 32, 32, 0.09)",
                  boxShadow: isSaved
                    ? "0 16px 38px -12px rgba(32, 118, 77, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.9)"
                    : "0 10px 28px -12px rgba(17, 17, 17, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.9)",
                  padding: "18px 24px 22px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  opacity: Math.min(1, artifactCardSpring * 1.4),
                  translate: `0px ${((1 - artifactCardSpring) * 24 - (isSaved ? savedSpring * 4 : 0)).toFixed(1)}px`,
                  scale: `${(0.95 + 0.05 * artifactCardSpring).toFixed(4)}`,
                }}
              >
                <div
                  style={{
                    height: 38,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 12,
                        fontWeight: 600,
                        letterSpacing: "0.05em",
                        color: GYRO_BLUE,
                        backgroundColor: GYRO_BLUE_SOFT,
                        padding: "4px 10px",
                        borderRadius: 8,
                      }}
                    >
                      Diagram
                    </span>
                    <span
                      style={{
                        fontFamily: FONT_DISPLAY,
                        fontSize: 19,
                        fontWeight: 600,
                        letterSpacing: "-0.025em",
                        color: GYRO_INK,
                      }}
                    >
                      Sync Architecture
                    </span>
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 12.5,
                        color: "#8A8A8E",
                      }}
                    >
                      v1
                    </span>
                  </div>

                  {/* Interactive Save -> Saving... -> ✓ Saved Button */}
                  <div style={{ position: "relative" }}>
                    {isSaved && savedPulse < 0.99 && (
                      <div
                        style={{
                          position: "absolute",
                          inset: -6,
                          borderRadius: 999,
                          border: `2px solid ${GYRO_GREEN}`,
                          scale: `${(0.94 + savedPulse * 0.45).toFixed(3)}`,
                          opacity: (1 - savedPulse) * 0.65,
                          pointerEvents: "none",
                        }}
                      />
                    )}
                    <div
                      style={{
                        position: "relative",
                        overflow: "hidden",
                        minWidth: 112,
                        height: 34,
                        padding: "0 16px",
                        borderRadius: 999,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontFamily: FONT_DISPLAY,
                        fontSize: 13.5,
                        fontWeight: 600,
                        backgroundColor: isSaved
                          ? GYRO_GREEN
                          : isSaving
                            ? GYRO_BLUE
                            : GYRO_INK,
                        color: "#FFFFFF",
                        boxShadow: isSaved
                          ? "0 6px 18px -4px rgba(32, 118, 77, 0.42)"
                          : isSaving
                            ? "0 6px 18px -4px rgba(49, 91, 202, 0.42)"
                            : "0 2px 6px rgba(17, 17, 17, 0.16)",
                        scale: isSaved
                          ? `${(0.94 + 0.06 * savedSpring).toFixed(3)}`
                          : "1",
                      }}
                    >
                      {isSaving && (
                        <div
                          style={{
                            position: "absolute",
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: `${(saveBarProgress * 100).toFixed(1)}%`,
                            backgroundColor: "rgba(255, 255, 255, 0.22)",
                          }}
                        />
                      )}
                      <span style={{ position: "relative", zIndex: 1 }}>
                        {isSaved ? "✓ Saved" : isSaving ? "Saving…" : "Save"}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Mini 3-Node Live Pipeline Preview */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 14,
                    marginTop: 8,
                  }}
                >
                  {[
                    { tag: "01", title: "Orchestrator", color: "#BD422C", delay: 0 },
                    { tag: "02", title: "Bounded Queue", color: GYRO_BLUE, delay: 0.28 },
                    { tag: "03", title: "Local Store", color: GYRO_GREEN, delay: 0.56 },
                  ].map((node, i) => {
                    const nodeP = interpolate(
                      buildProgress,
                      [node.delay, Math.min(1, node.delay + 0.42)],
                      [0, 1],
                      { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
                    );
                    return (
                      <React.Fragment key={node.tag}>
                        <div
                          style={{
                            flex: 1,
                            padding: "16px 18px",
                            borderRadius: 14,
                            backgroundColor: "#FFFFFF",
                            border: "1px solid rgba(32, 32, 32, 0.08)",
                            boxShadow: "0 4px 12px -6px rgba(17, 17, 17, 0.08)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 6,
                            opacity: nodeP,
                            translate: `0px ${((1 - nodeP) * 12).toFixed(1)}px`,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                            }}
                          >
                            <span
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: 11.5,
                                fontWeight: 600,
                                color: node.color,
                              }}
                            >
                              {node.tag}
                            </span>
                            <div
                              style={{
                                width: 7,
                                height: 7,
                                borderRadius: "50%",
                                backgroundColor: node.color,
                              }}
                            />
                          </div>
                          <div
                            style={{
                              fontFamily: FONT_DISPLAY,
                              fontSize: 17,
                              fontWeight: 600,
                              letterSpacing: "-0.02em",
                              color: GYRO_INK,
                            }}
                          >
                            {node.title}
                          </div>
                        </div>
                        {i < 2 && (
                          <span
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: 18,
                              color: "#B4B4BC",
                              opacity: nodeP,
                            }}
                          >
                            →
                          </span>
                        )}
                      </React.Fragment>
                    );
                  })}
                </div>

                {/* Progress Bar */}
                <div
                  style={{
                    height: 4,
                    borderRadius: 999,
                    backgroundColor: "rgba(32, 32, 32, 0.06)",
                    overflow: "hidden",
                    marginTop: 8,
                  }}
                >
                  <div
                    style={{
                      width: isSaved
                        ? "100%"
                        : isSaving
                          ? `${(saveBarProgress * 100).toFixed(1)}%`
                          : `${(buildProgress * 100).toFixed(1)}%`,
                      height: "100%",
                      borderRadius: 999,
                      backgroundColor: isSaved ? GYRO_GREEN : GYRO_BLUE,
                    }}
                  />
                </div>
              </div>
            )}
          </Interactive.Div>
        )}

        {/* =============================================================== */}
        {/* BEAT 4: REAL GYRO macOS APP SHELL + ARTIFACTS PAGE              */}
        {/* (Option 2: Fly-In & Stack + Real UI + Pin Click + Gloss Sweep)  */}
        {/* =============================================================== */}
        {appOpacity > 0.005 && (
          <Interactive.Div
            name="Real Gyro macOS Artifacts App"
            style={{
              position: "absolute",
              width: 1540,
              height: 760,
              borderRadius: 20,
              backgroundColor: "#F4F3F0",
              border: "1px solid rgba(32, 32, 32, 0.11)",
              boxShadow:
                "0 2px 6px rgba(17, 17, 17, 0.05), 0 42px 110px -22px rgba(17, 17, 17, 0.20), inset 0 1px 0 rgba(255, 255, 255, 0.95)",
              overflow: "hidden",
              display: "flex",
              flexDirection: "column",
              opacity: appOpacity,
              filter:
                appBlur > 0.1 ? `blur(${appBlur.toFixed(2)}px)` : undefined,
            }}
          >
            {/* Glossy Diagonal Glass Sheen sweeping across real macOS App Window */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                zIndex: 30,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  position: "absolute",
                  top: -120,
                  bottom: -120,
                  width: 380,
                  background:
                    "linear-gradient(112deg, transparent 22%, rgba(255, 255, 255, 0.52) 50%, transparent 78%)",
                  translate: `${windowSheenX.toFixed(1)}px 0px`,
                }}
              />
            </div>

            {/* Real macOS Window Rim (36px) */}
            <div
              style={{
                height: 36,
                padding: "0 16px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexShrink: 0,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ width: 11, height: 11, borderRadius: "50%", backgroundColor: "#FF5F56", border: "0.5px solid rgba(0,0,0,0.12)" }} />
                <div style={{ width: 11, height: 11, borderRadius: "50%", backgroundColor: "#FFBD2E", border: "0.5px solid rgba(0,0,0,0.12)" }} />
                <div style={{ width: 11, height: 11, borderRadius: "50%", backgroundColor: "#27C93F", border: "0.5px solid rgba(0,0,0,0.12)" }} />
              </div>
              <span
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 11.5,
                  color: "#8A8A8E",
                  letterSpacing: "0.02em",
                }}
              >
                Gyro — gyro-app · Artifacts
              </span>
              <div style={{ width: 48 }} />
            </div>

            {/* Real Gyro App Shell Body: Left Sidebar + Inset Rounded Artifacts Surface */}
            <div
              style={{
                flex: 1,
                display: "flex",
                minHeight: 0,
                padding: "0 12px 12px 0",
              }}
            >
              {/* Left Gyro Workspace Sidebar (216px) */}
              <aside
                style={{
                  width: 216,
                  padding: "6px 12px 12px 14px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  flexShrink: 0,
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {/* Brand row */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 9,
                      padding: "6px 10px 12px",
                    }}
                  >
                    <GyroMark size={18} color={GYRO_INK} />
                    <span
                      style={{
                        fontFamily: FONT_DISPLAY,
                        fontSize: 15,
                        fontWeight: 600,
                        letterSpacing: "-0.02em",
                        color: GYRO_INK,
                      }}
                    >
                      Gyro
                    </span>
                    <span
                      style={{
                        marginLeft: "auto",
                        fontFamily: FONT_MONO,
                        fontSize: 10.5,
                        color: "#8A8A8E",
                      }}
                    >
                      0.2.0
                    </span>
                  </div>

                  {/* Primary Navigation Items */}
                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: 9,
                      fontFamily: FONT_DISPLAY,
                      fontSize: 13.5,
                      fontWeight: 500,
                      color: "#52525B",
                      display: "flex",
                      alignItems: "center",
                      gap: 9,
                    }}
                  >
                    <span style={{ fontSize: 14, color: "#8A8A8E" }}>+</span>
                    <span>New thread</span>
                  </div>

                  {/* Active Artifacts Destination (real gyro-sidebar-artifacts-entry.is-active) */}
                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: 9,
                      backgroundColor: GYRO_BLUE_SOFT,
                      color: GYRO_BLUE,
                      fontFamily: FONT_DISPLAY,
                      fontSize: 13.5,
                      fontWeight: 600,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                      <LayersIcon size={14} color={GYRO_BLUE} />
                      <span>Artifacts</span>
                    </div>
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 11,
                        fontWeight: 600,
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {docked ? "12" : "11"}
                    </span>
                  </div>

                  {/* Workspace Threads Section */}
                  <div
                    style={{
                      marginTop: 18,
                      padding: "0 10px 4px",
                      fontFamily: FONT_MONO,
                      fontSize: 10.5,
                      fontWeight: 500,
                      letterSpacing: "0.08em",
                      textTransform: "uppercase",
                      color: "#8A8A8E",
                    }}
                  >
                    gyro-app
                  </div>
                  {[
                    "Sync pipeline",
                    "v0.2.0 launch",
                    "Model roles",
                    "Perf audit",
                  ].map((thread, idx) => (
                    <div
                      key={thread}
                      style={{
                        padding: "7px 10px",
                        borderRadius: 8,
                        fontFamily: FONT_DISPLAY,
                        fontSize: 13,
                        color: idx === 0 ? GYRO_INK : "#6E6E73",
                        fontWeight: idx === 0 ? 500 : 400,
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          width: 5,
                          height: 5,
                          borderRadius: "50%",
                          backgroundColor: idx === 0 ? GYRO_GREEN : "#C4C4C8",
                        }}
                      />
                      <span>{thread}</span>
                    </div>
                  ))}
                </div>

                {/* Sidebar footer */}
                <div
                  style={{
                    padding: "8px 10px",
                    fontFamily: FONT_MONO,
                    fontSize: 11,
                    color: "#8A8A8E",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <span>Local-first</span>
                  <span style={{ color: GYRO_GREEN }}>●</span>
                </div>
              </aside>

              {/* REAL INSET ARTIFACTS PAGE SURFACE (.gyro-artifacts-page) */}
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  borderRadius: 16,
                  backgroundColor: "#FFFFFF",
                  border: "1px solid rgba(32, 32, 32, 0.085)",
                  boxShadow: "0 1px 3px rgba(17, 17, 17, 0.04)",
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                }}
              >
                {/* 1. REAL .gyro-artifacts-header (height: 76px) */}
                <header
                  style={{
                    height: 76,
                    padding: "0 24px",
                    borderBottom: "1px solid rgba(32, 32, 32, 0.07)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 10,
                        backgroundColor: "#F4F3F0",
                        border: "1px solid rgba(32, 32, 32, 0.07)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <LayersIcon size={17} color={GYRO_INK} />
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span
                        style={{
                          fontFamily: FONT_DISPLAY,
                          fontSize: 18,
                          fontWeight: 600,
                          letterSpacing: "-0.025em",
                          color: GYRO_INK,
                          lineHeight: 1.15,
                        }}
                      >
                        Artifacts
                      </span>
                      <span
                        style={{
                          fontFamily: FONT_DISPLAY,
                          fontSize: 12.5,
                          color: "#71717A",
                        }}
                      >
                        Prototypes, documents, code, tables, and diagrams created across your chats.
                      </span>
                    </div>
                  </div>

                  {/* Real Header Actions: 12 items | This workspace / All workspaces | + New artifact */}
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 12,
                        fontWeight: 600,
                        fontVariantNumeric: "tabular-nums",
                        color: docked && slot1Glow > 0.1 ? GYRO_BLUE : "#52525B",
                        backgroundColor:
                          docked && slot1Glow > 0.1 ? GYRO_BLUE_SOFT : "#F4F3F0",
                        border: "1px solid rgba(32, 32, 32, 0.07)",
                        padding: "5px 10px",
                        borderRadius: 8,
                        scale: docked
                          ? `${(1 + 0.08 * slot1Glow).toFixed(3)}`
                          : "1",
                      }}
                    >
                      {docked ? "12 items" : "11 items"}
                    </span>

                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 2,
                        padding: 2,
                        borderRadius: 8,
                        backgroundColor: "#F4F3F0",
                        border: "1px solid rgba(32, 32, 32, 0.07)",
                        fontFamily: FONT_DISPLAY,
                        fontSize: 12,
                        fontWeight: 500,
                      }}
                    >
                      <span
                        style={{
                          padding: "5px 10px",
                          borderRadius: 6,
                          backgroundColor: "#FFFFFF",
                          color: GYRO_INK,
                          boxShadow: "0 1px 2px rgba(0, 0, 0, 0.06)",
                        }}
                      >
                        This workspace
                      </span>
                      <span style={{ padding: "5px 10px", color: "#71717A" }}>
                        All workspaces
                      </span>
                    </div>

                    <div
                      style={{
                        padding: "6px 12px",
                        borderRadius: 8,
                        backgroundColor: GYRO_INK,
                        color: "#FFFFFF",
                        fontFamily: FONT_DISPLAY,
                        fontSize: 12.5,
                        fontWeight: 500,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <span>+</span>
                      <span>New artifact</span>
                    </div>
                  </div>
                </header>

                {/* 2. REAL .gyro-artifacts-filters (height: 50px) */}
                <div
                  style={{
                    height: 50,
                    padding: "0 24px",
                    borderBottom: "1px solid rgba(32, 32, 32, 0.07)",
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    flexShrink: 0,
                  }}
                >
                  {/* Search input */}
                  <div
                    style={{
                      width: 210,
                      height: 30,
                      padding: "0 10px",
                      borderRadius: 8,
                      border: "1px solid rgba(32, 32, 32, 0.10)",
                      backgroundColor: "#FAF9F7",
                      display: "flex",
                      alignItems: "center",
                      gap: 7,
                      fontFamily: FONT_DISPLAY,
                      fontSize: 12.5,
                      color: "#9A9AA0",
                    }}
                  >
                    <span>⌕</span>
                    <span>Search artifacts…</span>
                  </div>

                  {/* Real Filter Tabs */}
                  <div style={{ display: "flex", alignItems: "center", gap: 4, flex: 1 }}>
                    {[
                      "All",
                      "Prototypes",
                      "Documents",
                      "Code",
                      "Tables",
                      "Diagrams",
                      "Pinned",
                    ].map((tab, i) => (
                      <span
                        key={tab}
                        style={{
                          padding: "4px 10px",
                          borderRadius: 7,
                          fontFamily: FONT_DISPLAY,
                          fontSize: 12.5,
                          fontWeight: 500,
                          backgroundColor: i === 0 ? GYRO_BLUE_SOFT : "transparent",
                          color: i === 0 ? GYRO_BLUE : "#6E6E73",
                          border:
                            i === 0
                              ? "1px solid rgba(49, 91, 202, 0.16)"
                              : "1px solid transparent",
                        }}
                      >
                        {tab}
                      </span>
                    ))}
                  </div>

                  <span
                    style={{
                      fontFamily: FONT_DISPLAY,
                      fontSize: 12,
                      color: "#6E6E73",
                      padding: "4px 10px",
                      borderRadius: 7,
                      border: "1px solid rgba(32, 32, 32, 0.09)",
                      backgroundColor: "#FAF9F7",
                    }}
                  >
                    Recently updated ▾
                  </span>
                </div>

                {/* 3. REAL TWO-PANE WORKSPACE (.gyro-artifacts-workspace) */}
                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    display: "grid",
                    gridTemplateColumns: "312px 1fr",
                  }}
                >
                  {/* LEFT LIST PANE (.gyro-artifacts-list-pane) with Fly-In & Stack Ripple! */}
                  <div
                    style={{
                      position: "relative",
                      borderRight: "1px solid rgba(32, 32, 32, 0.07)",
                      backgroundColor: "#FAF9F7",
                      padding: "12px 12px",
                      overflow: "hidden",
                    }}
                  >
                    {/* SLOT #1: Newly Docked "Sync Architecture" Row */}
                    {docked && (
                      <div
                        style={{
                          position: "absolute",
                          left: 12,
                          right: 12,
                          top: 12,
                          height: 66,
                          padding: "10px 12px",
                          borderRadius: 11,
                          backgroundColor: "#FFFFFF",
                          border: `1.5px solid rgba(49, 91, 202, ${(0.28 + 0.50 * slot1Glow).toFixed(2)})`,
                          boxShadow: `0 4px 16px -4px rgba(49, 91, 202, ${(0.16 + 0.22 * slot1Glow).toFixed(2)})`,
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 10,
                          scale: `${(0.95 + 0.05 * dockSpring).toFixed(4)}`,
                        }}
                      >
                        <div
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 7,
                            backgroundColor: GYRO_BLUE_SOFT,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                            marginTop: 2,
                          }}
                        >
                          <KindIcon kind="diagram" color={GYRO_BLUE} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span
                              style={{
                                fontFamily: FONT_DISPLAY,
                                fontSize: 13.5,
                                fontWeight: 600,
                                letterSpacing: "-0.015em",
                                color: GYRO_INK,
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              Sync Architecture
                            </span>
                            {isPinned && (
                              <span
                                style={{
                                  display: "inline-flex",
                                  color: GYRO_BLUE,
                                  scale: `${(0.5 + 0.5 * pinSpring).toFixed(3)}`,
                                }}
                              >
                                <PinIcon size={11} color={GYRO_BLUE} filled />
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              fontFamily: FONT_MONO,
                              fontSize: 11,
                              color: "#71717A",
                            }}
                          >
                            <span style={{ color: GYRO_BLUE, fontWeight: 600 }}>Diagram</span>
                            <span>·</span>
                            <span>v1</span>
                            <span>·</span>
                            <span style={{ color: "#8A8A8E" }}>Sync pipeline</span>
                          </div>
                        </div>
                        <span
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: 10.5,
                            color: GYRO_GREEN,
                            fontWeight: 600,
                          }}
                        >
                          now
                        </span>
                      </div>
                    )}

                    {/* EXISTING ROWS: Ripple smoothly down by +74px as Slot #1 lands! */}
                    {EXISTING_ROWS.map((row, idx) => {
                      const rowShiftSpring = spring({
                        frame: Math.max(0, frame - (272 + idx * 3)),
                        fps,
                        config: { mass: 0.95, stiffness: 210, damping: 25 },
                      });
                      const baseTop = 12 + idx * 74;
                      const shiftY = rowShiftSpring * 74;

                      return (
                        <div
                          key={row.title}
                          style={{
                            position: "absolute",
                            left: 12,
                            right: 12,
                            top: baseTop,
                            height: 66,
                            padding: "10px 12px",
                            borderRadius: 11,
                            backgroundColor: "transparent",
                            border: "1px solid transparent",
                            display: "flex",
                            alignItems: "flex-start",
                            gap: 10,
                            translate: `0px ${shiftY.toFixed(1)}px`,
                          }}
                        >
                          <div
                            style={{
                              width: 28,
                              height: 28,
                              borderRadius: 7,
                              backgroundColor: "#EFEFE9",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                              marginTop: 2,
                            }}
                          >
                            <KindIcon kind={row.kind} color="#6E6E73" />
                          </div>
                          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span
                                style={{
                                  fontFamily: FONT_DISPLAY,
                                  fontSize: 13.5,
                                  fontWeight: 500,
                                  letterSpacing: "-0.015em",
                                  color: "#3F3F46",
                                  whiteSpace: "nowrap",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                }}
                              >
                                {row.title}
                              </span>
                              {row.pinned && (
                                <PinIcon size={11} color="#8A8A8E" />
                              )}
                            </div>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                fontFamily: FONT_MONO,
                                fontSize: 11,
                                color: "#8A8A8E",
                              }}
                            >
                              <span>{row.badge}</span>
                              <span>·</span>
                              <span>{row.rev}</span>
                              <span>·</span>
                              <span>{row.chat}</span>
                            </div>
                          </div>
                          <span
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: 10.5,
                              color: "#A1A1AA",
                            }}
                          >
                            {row.time}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* RIGHT INSPECTOR PANE (.gyro-artifacts-detail-pane) */}
                  <section
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      minHeight: 0,
                      backgroundColor: "#FFFFFF",
                      opacity: Math.min(1, detailReveal * 1.4),
                    }}
                  >
                    {/* Real .gyro-artifact-detail-toolbar (height: 68px) */}
                    <header
                      style={{
                        height: 68,
                        padding: "0 22px",
                        borderBottom: "1px solid rgba(32, 32, 32, 0.07)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexShrink: 0,
                      }}
                    >
                      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                        <span
                          style={{
                            fontFamily: FONT_DISPLAY,
                            fontSize: 16.5,
                            fontWeight: 600,
                            letterSpacing: "-0.02em",
                            color: GYRO_INK,
                            lineHeight: 1.1,
                          }}
                        >
                          Sync Architecture
                        </span>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          {["Diagram", "v1", "1.8 KB", "Created by AI"].map((pill) => (
                            <span
                              key={pill}
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: 11,
                                color: "#6E6E73",
                                backgroundColor: "#F4F3F0",
                                padding: "2px 7px",
                                borderRadius: 6,
                              }}
                            >
                              {pill}
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Real Right Controls: Preview | Source | Edit  +  [Pin] [History] [Copy] [Download] */}
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 2,
                            padding: 2,
                            borderRadius: 8,
                            backgroundColor: "#F4F3F0",
                            border: "1px solid rgba(32, 32, 32, 0.07)",
                            fontFamily: FONT_DISPLAY,
                            fontSize: 12,
                            fontWeight: 500,
                            marginRight: 6,
                          }}
                        >
                          <span
                            style={{
                              padding: "5px 11px",
                              borderRadius: 6,
                              backgroundColor: "#FFFFFF",
                              color: GYRO_INK,
                              boxShadow: "0 1px 2px rgba(0, 0, 0, 0.06)",
                            }}
                          >
                            Preview
                          </span>
                          <span style={{ padding: "5px 10px", color: "#71717A" }}>
                            Source
                          </span>
                          <span style={{ padding: "5px 10px", color: "#71717A" }}>
                            Edit
                          </span>
                        </div>

                        {/* REAL PIN BUTTON (Cursor clicks here at f364!) */}
                        <div
                          style={{
                            position: "relative",
                            width: 32,
                            height: 32,
                            borderRadius: 8,
                            backgroundColor: isPinned ? GYRO_BLUE_SOFT : "transparent",
                            border: isPinned
                              ? "1px solid rgba(49, 91, 202, 0.32)"
                              : "1px solid rgba(32, 32, 32, 0.08)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            scale: isPinned
                              ? `${(0.9 + 0.1 * pinSpring).toFixed(3)}`
                              : "1",
                          }}
                        >
                          {isPinned && pinPulse < 0.99 && (
                            <div
                              style={{
                                position: "absolute",
                                inset: -6,
                                borderRadius: 12,
                                border: `2px solid ${GYRO_BLUE}`,
                                scale: `${(0.9 + pinPulse * 0.65).toFixed(3)}`,
                                opacity: (1 - pinPulse) * 0.72,
                                pointerEvents: "none",
                              }}
                            />
                          )}
                          <PinIcon
                            size={14}
                            color={isPinned ? GYRO_BLUE : "#52525B"}
                            filled={isPinned}
                          />
                        </div>

                        {/* History icon button */}
                        <div
                          style={{
                            width: 32,
                            height: 32,
                            borderRadius: 8,
                            border: "1px solid rgba(32, 32, 32, 0.08)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: "#52525B",
                            fontFamily: FONT_MONO,
                            fontSize: 12,
                          }}
                        >
                          ↺
                        </div>

                        {/* Copy icon button */}
                        <div
                          style={{
                            width: 32,
                            height: 32,
                            borderRadius: 8,
                            border: "1px solid rgba(32, 32, 32, 0.08)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: "#52525B",
                            fontFamily: FONT_MONO,
                            fontSize: 12,
                          }}
                        >
                          ❐
                        </div>

                        {/* Download icon button */}
                        <div
                          style={{
                            width: 32,
                            height: 32,
                            borderRadius: 8,
                            border: "1px solid rgba(32, 32, 32, 0.08)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: "#52525B",
                            fontFamily: FONT_MONO,
                            fontSize: 12,
                          }}
                        >
                          ↓
                        </div>
                      </div>
                    </header>

                    {/* Live Rendered Artifact Preview Canvas */}
                    <div
                      style={{
                        flex: 1,
                        padding: "30px 36px",
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "space-between",
                        backgroundColor: "#FDFDFC",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          justifyContent: "space-between",
                        }}
                      >
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <span
                            style={{
                              fontFamily: FONT_DISPLAY,
                              fontSize: 26,
                              fontWeight: 600,
                              letterSpacing: "-0.032em",
                              color: GYRO_INK,
                            }}
                          >
                            Local-First Sync Pipeline
                          </span>
                          <span
                            style={{
                              fontFamily: FONT_DISPLAY,
                              fontSize: 15,
                              color: "#71717A",
                            }}
                          >
                            Bounded retries with exponential backoff and instant local SQLite commit.
                          </span>
                        </div>
                        {isPinned && (
                          <span
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: 12,
                              fontWeight: 600,
                              color: GYRO_BLUE,
                              backgroundColor: GYRO_BLUE_SOFT,
                              border: "1px solid rgba(49, 91, 202, 0.22)",
                              padding: "5px 11px",
                              borderRadius: 999,
                              opacity: Math.min(1, pinSpring * 1.4),
                              scale: `${(0.88 + 0.12 * pinSpring).toFixed(3)}`,
                            }}
                          >
                            Pinned to workspace
                          </span>
                        )}
                      </div>

                      {/* Clean Rendered Diagram Surface */}
                      <div
                        style={{
                          padding: "32px 26px",
                          borderRadius: 16,
                          backgroundColor: "#F6F5F2",
                          border: "1px solid rgba(32, 32, 32, 0.06)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 14,
                        }}
                      >
                        {[
                          { tag: "01", label: "Orchestrator", sub: "Plans diff & tasks", color: "#BD422C" },
                          { tag: "02", label: "Bounded Queue", sub: "Max 5 · Backoff", color: GYRO_BLUE },
                          { tag: "03", label: "Local Store", sub: "SQLite · 26 ms", color: GYRO_GREEN },
                        ].map((node, i) => (
                          <React.Fragment key={node.tag}>
                            <div
                              style={{
                                flex: 1,
                                padding: "20px 20px",
                                borderRadius: 14,
                                backgroundColor: "#FFFFFF",
                                border: "1px solid rgba(32, 32, 32, 0.08)",
                                boxShadow: "0 4px 14px -6px rgba(17, 17, 17, 0.08)",
                                display: "flex",
                                flexDirection: "column",
                                gap: 7,
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                }}
                              >
                                <span
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: 11.5,
                                    fontWeight: 600,
                                    color: node.color,
                                  }}
                                >
                                  {node.tag}
                                </span>
                                <div
                                  style={{
                                    width: 7,
                                    height: 7,
                                    borderRadius: "50%",
                                    backgroundColor: node.color,
                                  }}
                                />
                              </div>
                              <div
                                style={{
                                  fontFamily: FONT_DISPLAY,
                                  fontSize: 19,
                                  fontWeight: 600,
                                  letterSpacing: "-0.024em",
                                  color: GYRO_INK,
                                }}
                              >
                                {node.label}
                              </div>
                              <div
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: 12,
                                  color: "#71717A",
                                }}
                              >
                                {node.sub}
                              </div>
                            </div>
                            {i < 2 && (
                              <span
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: 20,
                                  color: "#B4B4BC",
                                }}
                              >
                                →
                              </span>
                            )}
                          </React.Fragment>
                        ))}
                      </div>

                      {/* Inspector Footer */}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingTop: 12,
                          borderTop: "1px solid rgba(32, 32, 32, 0.06)",
                          fontFamily: FONT_MONO,
                          fontSize: 12,
                          color: "#71717A",
                        }}
                      >
                        <span>From thread: Sync pipeline · v1</span>
                        <span style={{ color: GYRO_GREEN, fontWeight: 600 }}>
                          ● Saved locally
                        </span>
                      </div>
                    </div>
                  </section>
                </div>
              </div>
            </div>

            {/* FLYING MINI ARTIFACT CARD: Shrinks smoothly from chat center into Slot #1! */}
            {showFlyingCard && (
              <div
                style={{
                  position: "absolute",
                  zIndex: 40,
                  // Target Slot #1 inside window: left = 216 + 12 = 228, top = 36 + 76 + 50 + 12 = 174, width = 288, height = 66
                  left: interpolate(flyProgress, [0, 1], [660, 228]),
                  top: interpolate(flyProgress, [0, 1], [310, 174]),
                  width: interpolate(flyProgress, [0, 1], [460, 288]),
                  height: interpolate(flyProgress, [0, 1], [118, 66]),
                  borderRadius: interpolate(flyProgress, [0, 1], [18, 11]),
                  backgroundColor: "#FFFFFF",
                  border: `1.5px solid ${GYRO_BLUE}`,
                  boxShadow:
                    "0 24px 56px -12px rgba(49, 91, 202, 0.34), 0 4px 12px rgba(17, 17, 17, 0.12)",
                  padding: "10px 14px",
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  rotate: `${((1 - flyProgress) * -3.5).toFixed(2)}deg`,
                }}
              >
                <div
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    backgroundColor: GYRO_BLUE_SOFT,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <KindIcon kind="diagram" color={GYRO_BLUE} />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <span
                    style={{
                      fontFamily: FONT_DISPLAY,
                      fontSize: 15,
                      fontWeight: 600,
                      color: GYRO_INK,
                    }}
                  >
                    Sync Architecture
                  </span>
                  <span
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: 11.5,
                      color: GYRO_BLUE,
                    }}
                  >
                    Diagram · v1 · Saving to Artifacts
                  </span>
                </div>
              </div>
            )}
          </Interactive.Div>
        )}
      </CinemaCamera>

      {/* Tactile Clicker: Click #1 "Save" (f212) -> Click #2 Real "Pin" (f364) */}
      <MinimalCursor
        x={cursorX}
        y={cursorY}
        opacity={cursorOpacity * sceneOpacity}
        clickProgress={clickProgress}
        ringColor={GYRO_BLUE}
      />
    </AbsoluteFill>
  );
};
