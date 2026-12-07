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
  StudioCursor,
} from "../ui/brand";
import {
  CameraRig,
  EASE_EXPO_OUT,
  EASE_PUNCH,
  EASE_SMOOTH,
  EASE_WHIP,
  LightStudioBackdrop,
} from "../ui/camera";

/**
 * Act 4 — Versioned Artifacts Toggle -> 3D Sculptural iPhone 17 Pro Preview (165 frames / 5.5s)
 * 0..54   : Whip-pans in from right onto a 2.1x macro segmented pill: "Revision 1 | Revision 2".
 *           Cursor clicks "Revision 2" at f38.
 * 54..90  : Camera pulls back & orbits as the pill morphs cleanly into a floating 3D iPhone 17 Pro.
 * 90..148 : Luxury orbital dolly with diagonal specular sweep while a Coral Compare line wipes Before -> After.
 * 148..165: Clean whip-pullout into crisp gallery white for Act 5.
 */
export const ArtifactDeviceScene: React.FC = () => {
  const frame = useCurrentFrame();

  const rev2 = frame >= 38;

  // Toggle -> Phone transition (frames 54..84)
  const deviceMorph = interpolate(frame, [54, 84], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_WHIP,
  });

  // Camera pan X: whip-in from +1200 -> 0
  const panX =
    frame < 20
      ? interpolate(frame, [0, 20], [1200, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : 0;

  // Camera zoom: 2.05x macro on toggle -> slight punch on click -> pull to 1.06x for phone -> gentle dolly 1.15x -> whip out 0.65x
  const zoom =
    frame < 54
      ? interpolate(frame, [0, 36, 44, 54], [2.1, 2.0, 2.12, 2.04], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : frame < 146
        ? interpolate(frame, [54, 86, 146], [2.04, 1.04, 1.14], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_EXPO_OUT,
          })
        : interpolate(frame, [146, 165], [1.14, 0.58], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_WHIP,
          });

  // 3D Orbital angles
  const rotateY =
    frame < 54
      ? interpolate(frame, [0, 54], [14, 10], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_EXPO_OUT,
        })
      : interpolate(frame, [54, 86, 148], [10, -14, 7], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_SMOOTH,
        });

  const rotateX =
    frame < 54
      ? 8
      : interpolate(frame, [54, 86, 148], [8, 5, 2], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });

  const motionBlur =
    frame < 16
      ? interpolate(frame, [0, 16], [14, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      : interpolate(frame, [148, 165], [0, 10], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });

  // Toggle thumb position (0 = Revision 1, 1 = Revision 2)
  const toggleSlide = interpolate(frame, [38, 50], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_PUNCH,
  });
  const rev2Lit = toggleSlide > 0.45;

  // Cursor glides onto Revision 2 (x=1140, y=566 in 1920x1080 screen space at ~2x zoom)
  const cursorX = interpolate(frame, [12, 36, 52], [1420, 1140, 1280], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });
  const cursorY = interpolate(frame, [12, 36, 52], [720, 566, 660], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });
  const cursorOpacity = interpolate(frame, [10, 18, 48, 56], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const clickProgress = interpolate(frame, [36, 52], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Compare slider wipe inside iPhone screen (frames 90..138)
  const comparePct = interpolate(frame, [90, 138], [16, 86], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  // Diagonal glass reflection sweep across the iPhone
  const glassSweepX = interpolate(frame, [78, 148], [-420, 460], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const sceneFadeOut = interpolate(frame, [152, 165], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      name="Artifacts and Device Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={panX}
        cobaltIntensity={deviceMorph < 0.5 ? 0.12 : 0.07}
        coralIntensity={deviceMorph > 0.5 ? 0.13 : 0.04}
      />

      <CameraRig
        zoom={zoom}
        panX={panX}
        rotateX={rotateX}
        rotateY={rotateY}
        blurPx={motionBlur}
      >
        <div
          style={{
            position: "relative",
            width: 1920,
            height: 1080,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            opacity: sceneFadeOut,
          }}
        >
          {/* Beat 1: Single Sculptural Segmented Toggle (Revision 1 | Revision 2) */}
          {deviceMorph < 0.98 && (
            <Interactive.Div
              name="Revision Toggle Pill"
              style={{
                position: "absolute",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 20,
                opacity: 1 - deviceMorph,
                scale: `${(1 - deviceMorph * 0.25).toFixed(4)}`,
                translate: `0px ${(-deviceMorph * 60).toFixed(1)}px`,
              }}
            >
              <div
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 16,
                  letterSpacing: "0.14em",
                  textTransform: "uppercase",
                  color: rev2 ? "#2056EE" : "#6E6E73",
                  fontWeight: 500,
                }}
              >
                {rev2 ? "ARTIFACTS · REVISION 2 VERIFIED" : "ARTIFACTS LIBRARY"}
              </div>

              <div
                style={{
                  position: "relative",
                  width: 468,
                  height: 86,
                  padding: 8,
                  borderRadius: 24,
                  backgroundColor: "#FFFFFF",
                  border: "1px solid rgba(16, 17, 20, 0.09)",
                  boxShadow:
                    "0 2px 6px rgba(16, 17, 20, 0.05), 0 28px 64px -14px rgba(32, 86, 238, 0.18), 0 18px 34px -12px rgba(16, 17, 20, 0.10)",
                  display: "flex",
                  alignItems: "center",
                }}
              >
                {/* Sliding active thumb */}
                <div
                  style={{
                    position: "absolute",
                    top: 8,
                    left: 8,
                    width: 226,
                    height: 70,
                    borderRadius: 17,
                    backgroundColor: rev2Lit ? "#2056EE" : "#101114",
                    boxShadow: rev2Lit
                      ? "0 10px 24px rgba(32, 86, 238, 0.35)"
                      : "0 8px 20px rgba(16, 17, 20, 0.22)",
                    translate: `${(toggleSlide * 226).toFixed(1)}px 0px`,
                  }}
                />
                <div
                  style={{
                    flex: 1,
                    textAlign: "center",
                    fontFamily: FONT_TEXT,
                    fontSize: 25,
                    fontWeight: 500,
                    color: !rev2Lit ? "#FFFFFF" : "#6E6E73",
                    position: "relative",
                    zIndex: 2,
                  }}
                >
                  Revision 1
                </div>
                <div
                  style={{
                    flex: 1,
                    textAlign: "center",
                    fontFamily: FONT_TEXT,
                    fontSize: 25,
                    fontWeight: 500,
                    color: rev2Lit ? "#FFFFFF" : "#6E6E73",
                    position: "relative",
                    zIndex: 2,
                  }}
                >
                  Revision 2
                </div>
              </div>
            </Interactive.Div>
          )}

          {/* Beat 2: Floating 3D iPhone 17 Pro Hardware Preview */}
          {deviceMorph > 0.02 && (
            <Interactive.Div
              name="iPhone 17 Pro Hardware"
              style={{
                position: "absolute",
                display: "flex",
                alignItems: "center",
                gap: 88,
                opacity: deviceMorph,
                scale: `${(0.78 + 0.22 * deviceMorph).toFixed(4)}`,
                translate: `0px ${((1 - deviceMorph) * 70).toFixed(1)}px`,
              }}
            >
              {/* Left minimal caption — 3 words only */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 14,
                  width: 440,
                }}
              >
                <div
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: 19,
                    letterSpacing: "0.14em",
                    textTransform: "uppercase",
                    color: "#F05A34",
                    fontWeight: 500,
                  }}
                >
                  NATIVE PREVIEW
                </div>
                <div
                  style={{
                    fontFamily: FONT_DISPLAY,
                    fontSize: 72,
                    fontWeight: 500,
                    letterSpacing: "-0.042em",
                    color: "#101114",
                    lineHeight: 1.02,
                  }}
                >
                  Compare
                  <br />
                  every pixel.
                </div>
                <div
                  style={{
                    fontFamily: FONT_TEXT,
                    fontSize: 24,
                    color: "#64646A",
                    marginTop: 4,
                    whiteSpace: "nowrap",
                  }}
                >
                  iPhone &amp; iPad Simulator · live
                </div>
              </div>

              {/* Sculptural iPhone 17 Pro Titanium Bezel */}
              <div
                style={{
                  width: 374,
                  height: 766,
                  borderRadius: 60,
                  background:
                    "linear-gradient(145deg, #27272B 0%, #111114 55%, #1F1F24 100%)",
                  padding: 13,
                  border: "2px solid rgba(255, 255, 255, 0.24)",
                  boxShadow:
                    "0 6px 16px rgba(16, 17, 20, 0.14), 0 48px 110px -20px rgba(16, 17, 20, 0.34), 0 28px 60px -18px rgba(240, 90, 52, 0.20)",
                  position: "relative",
                  overflow: "hidden",
                }}
              >
                {/* Inner Crisp Light-Mode iOS Screen */}
                <div
                  style={{
                    width: "100%",
                    height: "100%",
                    borderRadius: 48,
                    backgroundColor: "#FFFFFF",
                    position: "relative",
                    overflow: "hidden",
                  }}
                >
                  {/* Dynamic Island */}
                  <div
                    style={{
                      position: "absolute",
                      top: 15,
                      left: "50%",
                      marginLeft: -50,
                      width: 100,
                      height: 28,
                      borderRadius: 999,
                      backgroundColor: "#0D0D10",
                      zIndex: 12,
                    }}
                  />

                  {/* AFTER screen (polished light iOS UI) */}
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      padding: "68px 26px 28px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 18,
                      backgroundColor: "#FAF9F7",
                    }}
                  >
                    <div
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 13,
                        color: "#2056EE",
                        letterSpacing: "0.09em",
                        textTransform: "uppercase",
                      }}
                    >
                      AURORA · AFTER
                    </div>
                    <div
                      style={{
                        fontFamily: FONT_DISPLAY,
                        fontSize: 34,
                        fontWeight: 600,
                        color: "#101114",
                        letterSpacing: "-0.035em",
                        lineHeight: 1.08,
                      }}
                    >
                      Sync healthy
                    </div>
                    <div
                      style={{
                        padding: "20px 22px",
                        borderRadius: 22,
                        backgroundColor: "#FFFFFF",
                        border: "1px solid rgba(16, 17, 20, 0.08)",
                        boxShadow: "0 12px 30px rgba(16, 17, 20, 0.06)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 12,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          fontFamily: FONT_TEXT,
                          fontSize: 18,
                          color: "#64646A",
                        }}
                      >
                        <span>Retry cap</span>
                        <strong style={{ color: "#101114" }}>5 attempts</strong>
                      </div>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          fontFamily: FONT_TEXT,
                          fontSize: 18,
                          color: "#64646A",
                        }}
                      >
                        <span>Backoff</span>
                        <strong style={{ color: "#178A5B" }}>Exponential</strong>
                      </div>
                      <div
                        style={{
                          height: 9,
                          borderRadius: 999,
                          backgroundColor: "#ECEEF5",
                          overflow: "hidden",
                          marginTop: 6,
                        }}
                      >
                        <div
                          style={{
                            width: "92%",
                            height: "100%",
                            borderRadius: 999,
                            background:
                              "linear-gradient(90deg, #2056EE, #178A5B)",
                          }}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        padding: "16px 20px",
                        borderRadius: 16,
                        backgroundColor: "#2056EE",
                        color: "#FFFFFF",
                        fontFamily: FONT_TEXT,
                        fontSize: 18,
                        fontWeight: 500,
                        textAlign: "center",
                        boxShadow: "0 12px 26px rgba(32, 86, 238, 0.28)",
                      }}
                    >
                      Flush queue
                    </div>

                    <div
                      style={{
                        marginTop: "auto",
                        padding: "13px 16px",
                        borderRadius: 16,
                        backgroundColor: "rgba(23, 138, 91, 0.11)",
                        fontFamily: FONT_MONO,
                        fontSize: 14,
                        color: "#178A5B",
                        textAlign: "center",
                      }}
                    >
                      ✓ Rebuild verified
                    </div>
                  </div>

                  {/* BEFORE wireframe state clipped to right of Coral Compare line */}
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      clipPath: `inset(0 0 0 ${comparePct.toFixed(1)}%)`,
                      backgroundColor: "#EDEDEF",
                      padding: "68px 26px 28px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 18,
                    }}
                  >
                    <div
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 13,
                        color: "#8E8E93",
                        letterSpacing: "0.09em",
                        textTransform: "uppercase",
                      }}
                    >
                      AURORA · BEFORE
                    </div>
                    <div
                      style={{
                        fontFamily: FONT_DISPLAY,
                        fontSize: 34,
                        fontWeight: 600,
                        color: "#7E7E85",
                        letterSpacing: "-0.035em",
                        lineHeight: 1.08,
                      }}
                    >
                      Retrying…
                    </div>
                    <div
                      style={{
                        padding: "20px 22px",
                        borderRadius: 14,
                        backgroundColor: "#FFFFFF",
                        border: "1.5px dashed #C7C7CC",
                        display: "flex",
                        flexDirection: "column",
                        gap: 12,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          fontFamily: FONT_TEXT,
                          fontSize: 18,
                          color: "#8E8E93",
                        }}
                      >
                        <span>Retry cap</span>
                        <strong style={{ color: "#B83249" }}>∞ Unbounded</strong>
                      </div>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          fontFamily: FONT_TEXT,
                          fontSize: 18,
                          color: "#8E8E93",
                        }}
                      >
                        <span>Backoff</span>
                        <strong>None</strong>
                      </div>
                    </div>
                  </div>

                  {/* Coral Compare Wipe Line + Handle */}
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: `${comparePct.toFixed(1)}%`,
                      width: 3,
                      backgroundColor: "#F05A34",
                      boxShadow: "0 0 18px rgba(240, 90, 52, 0.72)",
                      zIndex: 10,
                    }}
                  >
                    <div
                      style={{
                        position: "absolute",
                        top: "52%",
                        left: -15,
                        width: 32,
                        height: 32,
                        borderRadius: "50%",
                        backgroundColor: "#F05A34",
                        border: "3px solid #FFFFFF",
                        boxShadow: "0 6px 18px rgba(16, 17, 20, 0.32)",
                      }}
                    />
                  </div>
                </div>

                {/* Luxury diagonal specular glass reflection sweep */}
                <div
                  style={{
                    position: "absolute",
                    inset: -80,
                    background:
                      "linear-gradient(118deg, transparent 40%, rgba(255, 255, 255, 0.24) 50%, transparent 60%)",
                    translate: `${glassSweepX.toFixed(1)}px 0px`,
                    pointerEvents: "none",
                    zIndex: 20,
                  }}
                />
              </div>
            </Interactive.Div>
          )}
        </div>
      </CameraRig>

      <StudioCursor
        x={cursorX}
        y={cursorY}
        opacity={cursorOpacity}
        clickProgress={clickProgress}
      />
    </AbsoluteFill>
  );
};
