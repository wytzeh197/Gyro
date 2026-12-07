import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  spring,
  useVideoConfig,
} from "remotion";
import {
  FONT_DISPLAY,
  FONT_MONO,
  ProviderMark,
  type ProviderId,
} from "../ui/brand";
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

type BadgeSpec = {
  provider: ProviderId;
  model: string;
  meta: string;
  accent: string;
};

const SLOT_LABELS = ["Orchestrator", "Advisor", "Workers"] as const;

const INITIAL_BADGES: BadgeSpec[] = [
  {
    provider: "anthropic",
    model: "Claude Opus 5.5",
    meta: "HIGH",
    accent: "#D95D39",
  },
  {
    provider: "gemini",
    model: "Gemini 4 Neon",
    meta: "/ADVISOR",
    accent: "#2056EE",
  },
  {
    provider: "openai",
    model: "GPT-6.2 Sol",
    meta: "FAST",
    accent: "#178A5B",
  },
];

const SWAP_BADGE: BadgeSpec = {
  provider: "openai",
  model: "GPT-6.2 Astra",
  meta: "/ADVISOR",
  accent: "#111111",
};

/**
 * Scene 2 — Model Roles: Snap-On Hardware + Shallow DOF Macro Follow & Direct Rightward Glide
 * (0:04 - 0:11 | from 240, 446f @ 60fps; glides smoothly out over local 420..446 into Scene 3)
 */
export const V5RolesHardwareScene: React.FC<{ standalone?: boolean }> = ({
  standalone = true,
}) => {
  const frame = usePacedFrame();
  const { fps } = useVideoConfig();

  // Seamless emergence from Scene 1's Z-push (f4..24) and brisk rightward whip-glide exit (f414..432)
  const enterOpacity = interpolate(frame, [4, 24], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_GLIDE_IN,
  });
  const exitOpacity = interpolate(frame, [414, 432], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });
  const stageOpacity = enterOpacity * exitOpacity;

  // Drop-in start frames (land solidly ~16f later: f56, f98, f140)
  const dropStarts = [40, 82, 124];

  // Advisor swap triggered by cursor click at f214 — crisp eject BEFORE replacement drops in
  const flickOut = interpolate(frame, [216, 236], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXIT,
  });
  const swapDropSpring = spring({
    frame: Math.max(0, frame - 237),
    fps,
    config: { mass: 1.0, stiffness: 275, damping: 28 },
  });
  const swapActive = frame >= 237;

  // Impact micro-recoil on chassis + subtle lens kick on each magnetic lock (f56, f98, f140, f253)
  const impactFrames = [56, 98, 140, 253];
  let chassisRecoilY = 0;
  let cameraKick = 0;
  for (const imp of impactFrames) {
    if (frame >= imp && frame <= imp + 18) {
      const p = (frame - imp) / 18;
      chassisRecoilY += Math.sin(p * Math.PI) * (1 - p) * 6;
      cameraKick += Math.sin(p * Math.PI) * (1 - p) * 0.024;
    }
  }

  // Tight macro camera follow nudge as cursor flicks old badge up-right and new one snaps in
  const macroFollowY = interpolate(
    frame,
    [212, 230, 246, 264],
    [0, -20, 10, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );
  const macroFollowX = interpolate(
    frame,
    [212, 232, 254],
    [0, -14, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );

  // Subtle shallow depth-of-field blur on outer Orchestrator & Workers slots during macro Advisor focus
  const outerDofBlur =
    frame < 270
      ? interpolate(frame, [156, 206], [0, 3.6], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        })
      : interpolate(frame, [270, 326], [3.6, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_DECISIVE,
        });

  // Cinema Camera Choreography:
  // Emerge from Z-push (0.78 -> 1.05) -> track drops -> tight 1.35x macro on Advisor ->
  // quick crisp pullout (f268..328) -> brief living read -> direct rightward glide into Scene 3 (f394..446)!
  const camZoom =
    (frame < 394
      ? interpolate(
          frame,
          [0, 34, 152, 206, 268, 328, 394],
          [0.78, 1.05, 1.07, 1.35, 1.35, 1.01, 1.03],
          {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          },
        )
      : interpolate(frame, [394, 446], [1.03, 0.96], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_OUT,
        })) + cameraKick;

  const camPanX =
    (frame < 394
      ? interpolate(
          frame,
          [0, 48, 92, 134, 188, 328, 394],
          [0, 96, 0, -96, 0, 0, -18],
          {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          },
        )
      : interpolate(frame, [394, 434], [-18, -1920], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXIT,
        })) + macroFollowX;

  const camPanY =
    interpolate(
      frame,
      [0, 34, 156, 206, 268, 328],
      [24, 6, 6, 36, 36, 0],
      {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE_DECISIVE,
      },
    ) + macroFollowY;

  const camRotateX = interpolate(
    frame,
    [0, 38, 206, 268, 328],
    [11, 5.5, 4.2, 4.2, 0.8],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );

  const camRotateY =
    frame < 394
      ? interpolate(
          frame,
          [0, 48, 92, 134, 206, 268, 328],
          [-5, 4.0, 0, -4.0, 2.2, -1.8, 0],
          {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_DECISIVE,
          },
        )
      : interpolate(frame, [394, 446], [0, -11.5], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_GLIDE_OUT,
        });

  // Subtle motion blur on entry emergence & rightward exit glide
  const transitionBlur =
    interpolate(frame, [0, 24], [7.5, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_GLIDE_IN,
    }) +
    interpolate(frame, [402, 446], [0, 10], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_GLIDE_OUT,
    });

  // Tactile Cursor Choreography: arcs onto Advisor badge (center), clicks & flicks up-right at f214!
  const cursorOpacity = interpolate(frame, [178, 192, 274, 294], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const cursorX = interpolate(
    frame,
    [178, 210, 216, 240, 294],
    [1310, 992, 992, 1085, 1250],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );
  const cursorY = interpolate(
    frame,
    [178, 210, 216, 240, 294],
    [760, 526, 526, 350, 460],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );
  const clickProgress = interpolate(frame, [212, 240], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Specular light sheen sweeping across the machined chassis after replacement lock (f254..f330)
  const chassisSheenX = interpolate(frame, [252, 334], [-960, 1460], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_DECISIVE,
  });

  return (
    <AbsoluteFill
      name="Model Roles — Snap-On Hardware"
      style={{
        backgroundColor: standalone ? "#F8F8F6" : "transparent",
        overflow: "hidden",
      }}
    >
      {standalone && (
        <WarmLightCanvas
          phaseOffset={240}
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
        blurPx={transitionBlur}
        opacity={stageOpacity}
        driftPhase={240}
        driftAmount={0.9}
      >
        <Interactive.Div
          name="Hardware Roles Stage"
          style={{
            position: "relative",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 48,
          }}
        >
          {/* Minimal Light-Mode Machined Hardware Frame */}
          <div
            style={{
              position: "relative",
              width: 1360,
              padding: "34px 36px",
              borderRadius: 36,
              backgroundColor: "#EFEFE9",
              border: "1px solid rgba(17, 17, 17, 0.09)",
              boxShadow:
                "0 2px 4px rgba(17, 17, 17, 0.04), 0 36px 90px -20px rgba(17, 17, 17, 0.15), inset 0 1.5px 0 rgba(255, 255, 255, 0.94)",
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr",
              gap: 24,
              translate: `0px ${chassisRecoilY.toFixed(2)}px`,
            }}
          >
            {/* Subtle clipped specular light sheen across the machined frame */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: 36,
                overflow: "hidden",
                pointerEvents: "none",
                zIndex: 1,
              }}
            >
              <div
                style={{
                  position: "absolute",
                  top: -80,
                  bottom: -80,
                  width: 340,
                  background:
                    "linear-gradient(110deg, transparent 20%, rgba(255, 255, 255, 0.65) 50%, transparent 80%)",
                  translate: `${chassisSheenX.toFixed(1)}px 0px`,
                }}
              />
            </div>

            {SLOT_LABELS.map((slotLabel, idx) => {
              const dropSpring = spring({
                frame: Math.max(0, frame - dropStarts[idx]),
                fps,
                config: { mass: 1.0, stiffness: 255, damping: 28 },
              });
              const hasStarted = frame >= dropStarts[idx];
              const locked = frame >= dropStarts[idx] + 16;

              const lockFrame =
                idx === 1 && swapActive ? 253 : dropStarts[idx] + 16;
              const lockFlash =
                frame >= lockFrame && frame <= lockFrame + 26
                  ? interpolate(
                      frame,
                      [lockFrame, lockFrame + 6, lockFrame + 26],
                      [0, 1, 0],
                      { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
                    )
                  : 0;

              const isAdvisor = idx === 1;
              const badge = INITIAL_BADGES[idx];
              const slotDofBlur = !isAdvisor ? outerDofBlur : 0;

              return (
                <div
                  key={slotLabel}
                  style={{
                    position: "relative",
                    zIndex: isAdvisor ? 4 : 2,
                    display: "flex",
                    flexDirection: "column",
                    gap: 16,
                    filter:
                      slotDofBlur > 0.1
                        ? `blur(${slotDofBlur.toFixed(2)}px)`
                        : undefined,
                    opacity: !isAdvisor ? 1 - outerDofBlur * 0.045 : 1,
                  }}
                >
                  {/* Slot label + status LED */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "0 8px",
                    }}
                  >
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 16,
                        fontWeight: 500,
                        letterSpacing: "0.08em",
                        textTransform: "uppercase",
                        color: locked ? "#111111" : "#8A8A8E",
                      }}
                    >
                      {slotLabel}
                    </span>
                    <div
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        backgroundColor: locked
                          ? isAdvisor && swapActive
                            ? "#111111"
                            : badge.accent
                          : "rgba(17, 17, 17, 0.14)",
                        boxShadow:
                          lockFlash > 0.05
                            ? `0 0 14px ${isAdvisor && swapActive ? "#111111" : badge.accent}`
                            : "none",
                      }}
                    />
                  </div>

                  {/* Recessed hardware socket */}
                  <div
                    style={{
                      position: "relative",
                      height: 224,
                      borderRadius: 24,
                      backgroundColor: "#E5E5DF",
                      border:
                        lockFlash > 0.05
                          ? `1.5px solid rgba(32, 86, 238, ${(0.45 * lockFlash).toFixed(2)})`
                          : "1px solid rgba(17, 17, 17, 0.07)",
                      boxShadow:
                        "inset 0 4px 14px rgba(17, 17, 17, 0.08), inset 0 1px 2px rgba(17, 17, 17, 0.06), 0 1px 0 rgba(255, 255, 255, 0.8)",
                      padding: 10,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      overflow: "visible",
                    }}
                  >
                    <div
                      style={{
                        position: "absolute",
                        inset: 16,
                        borderRadius: 16,
                        border: "1px dashed rgba(17, 17, 17, 0.11)",
                        pointerEvents: "none",
                      }}
                    />

                    {/* Primary Badge */}
                    {hasStarted && !(isAdvisor && flickOut >= 0.99) && (
                      <div
                        style={{
                          position: "absolute",
                          inset: 10,
                          borderRadius: 18,
                          backgroundColor: "#FFFFFF",
                          border: "1px solid rgba(17, 17, 17, 0.09)",
                          boxShadow:
                            "0 1px 2px rgba(17, 17, 17, 0.06), 0 12px 26px -8px rgba(17, 17, 17, 0.14), inset 0 1px 0 rgba(255, 255, 255, 1)",
                          padding: "24px 24px",
                          display: "flex",
                          flexDirection: "column",
                          justifyContent: "space-between",
                          opacity: isAdvisor
                            ? Math.min(1, dropSpring * 1.4) * (1 - flickOut)
                            : Math.min(1, dropSpring * 1.4),
                          translate: isAdvisor
                            ? `${(flickOut * 185).toFixed(1)}px ${((1 - dropSpring) * -420 - flickOut * 430).toFixed(1)}px`
                            : `0px ${((1 - dropSpring) * -420).toFixed(1)}px`,
                          rotate: isAdvisor
                            ? `${(flickOut * 15).toFixed(2)}deg`
                            : "0deg",
                          scale: `${(1 + (1 - dropSpring) * 0.06).toFixed(4)}`,
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                          }}
                        >
                          <div
                            style={{
                              width: 50,
                              height: 50,
                              borderRadius: 14,
                              backgroundColor: "#F6F6F4",
                              border: "1px solid rgba(17, 17, 17, 0.06)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <ProviderMark
                              provider={badge.provider}
                              size={28}
                              lightSurface
                            />
                          </div>
                          <span
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: 13,
                              fontWeight: 500,
                              letterSpacing: "0.06em",
                              color: badge.accent,
                              backgroundColor: `${badge.accent}14`,
                              padding: "5px 11px",
                              borderRadius: 999,
                            }}
                          >
                            {badge.meta}
                          </span>
                        </div>

                        <div
                          style={{
                            fontFamily: FONT_DISPLAY,
                            fontSize: 30,
                            fontWeight: 600,
                            letterSpacing: "-0.032em",
                            color: "#111111",
                            lineHeight: 1.1,
                          }}
                        >
                          {badge.model}
                        </div>
                      </div>
                    )}

                    {/* Replacement Badge snapping cleanly into Advisor slot */}
                    {isAdvisor && swapActive && (
                      <div
                        style={{
                          position: "absolute",
                          inset: 10,
                          borderRadius: 18,
                          backgroundColor: "#FFFFFF",
                          border: "1.5px solid rgba(17, 17, 17, 0.16)",
                          boxShadow:
                            "0 1px 2px rgba(17, 17, 17, 0.06), 0 16px 32px -8px rgba(17, 17, 17, 0.16), inset 0 1px 0 rgba(255, 255, 255, 1)",
                          padding: "24px 24px",
                          display: "flex",
                          flexDirection: "column",
                          justifyContent: "space-between",
                          opacity: Math.min(1, swapDropSpring * 1.45),
                          translate: `0px ${((1 - swapDropSpring) * -360).toFixed(1)}px`,
                          scale: `${(1 + (1 - swapDropSpring) * 0.05).toFixed(4)}`,
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                          }}
                        >
                          <div
                            style={{
                              width: 50,
                              height: 50,
                              borderRadius: 14,
                              backgroundColor: "#F6F6F4",
                              border: "1px solid rgba(17, 17, 17, 0.06)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <ProviderMark
                              provider={SWAP_BADGE.provider}
                              size={28}
                              lightSurface
                            />
                          </div>
                          <span
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: 13,
                              fontWeight: 500,
                              letterSpacing: "0.06em",
                              color: "#111111",
                              backgroundColor: "rgba(17, 17, 17, 0.07)",
                              padding: "5px 11px",
                              borderRadius: 999,
                            }}
                          >
                            {SWAP_BADGE.meta}
                          </span>
                        </div>

                        <div
                          style={{
                            fontFamily: FONT_DISPLAY,
                            fontSize: 30,
                            fontWeight: 600,
                            letterSpacing: "-0.032em",
                            color: "#111111",
                            lineHeight: 1.1,
                          }}
                        >
                          {SWAP_BADGE.model}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Editorial headline cleanly below the hardware unit */}
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 48,
              fontWeight: 500,
              letterSpacing: "-0.034em",
              color: "#111111",
              lineHeight: 1.08,
              filter:
                outerDofBlur > 0.1
                  ? `blur(${(outerDofBlur * 0.45).toFixed(2)}px)`
                  : undefined,
            }}
          >
            Pick a model for every role.
          </div>
        </Interactive.Div>
      </CinemaCamera>

      {/* Tactile Clicker Pointer in Screen Space */}
      <MinimalCursor
        x={cursorX}
        y={cursorY}
        opacity={cursorOpacity * stageOpacity}
        clickProgress={clickProgress}
        ringColor="#2056EE"
      />
    </AbsoluteFill>
  );
};
