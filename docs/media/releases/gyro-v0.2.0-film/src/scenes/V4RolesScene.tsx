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
  EASE_SMOOTH,
  LightStudioBackdrop,
} from "../ui/camera";

type RoleCard = {
  role: string;
  provider: ProviderId;
  model: string;
  detail: string;
  tag: string;
  accent: string;
};

const ROLE_CARDS: RoleCard[] = [
  {
    role: "Orchestrator",
    provider: "anthropic",
    model: "Claude Opus 5.5",
    detail: "Plans & writes the implementation",
    tag: "High",
    accent: "#D95D39",
  },
  {
    role: "Advisor",
    provider: "gemini",
    model: "Gemini 4 Neon",
    detail: "Read-only /advisor second opinion",
    tag: "/advisor",
    accent: "#2056EE",
  },
  {
    role: "Workers",
    provider: "openai",
    model: "GPT-6.2 Sol",
    detail: "Handles parallel sub-agent tasks",
    tag: "Fast",
    accent: "#178A5B",
  },
];

/**
 * Act 2 — Model Roles: Statement First -> Visual Proof (180 frames / 6.0s)
 * Step A (0..52f): Clean unobstructed statement card: "Pick a model for every role."
 * Step B (52..180f): 3 symmetrical light-mode role cards with smooth centered spotlight glide.
 */
export const V4RolesScene: React.FC = () => {
  const frame = useCurrentFrame();

  const inStatement = frame < 52;

  // Step A: Statement card timing (0..52f)
  const stmtOpacity = interpolate(frame, [0, 14, 38, 52], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });
  const stmtZoom = interpolate(frame, [0, 22, 52], [1.12, 1.0, 0.96], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });

  // Step B: Proof cards timing (52..180f)
  const local = Math.max(0, frame - 52);
  const proofOpacity = interpolate(local, [0, 16, 112, 128], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_SMOOTH,
  });

  const activeIdx =
    local < 18 ? -1 : local < 46 ? 0 : local < 76 ? 1 : local < 102 ? 2 : -1;

  const zoom = interpolate(
    local,
    [0, 20, 32, 60, 88, 112],
    [0.95, 1.0, 1.2, 1.22, 1.2, 1.0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_SMOOTH,
    },
  );

  const panX = interpolate(
    local,
    [0, 20, 34, 44, 60, 74, 88, 100, 114],
    [0, 0, 265, 265, 0, 0, -265, -265, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_SMOOTH,
    },
  );

  const rotateY = interpolate(
    local,
    [20, 34, 60, 88, 114],
    [0, 4.5, 0, -4.5, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_SMOOTH,
    },
  );

  return (
    <AbsoluteFill
      name="V4 Model Roles Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={inStatement ? 0 : panX}
        cobaltIntensity={activeIdx === 1 ? 0.13 : 0.08}
        coralIntensity={activeIdx === 0 ? 0.10 : 0.05}
      />

      {inStatement ? (
        <CameraRig zoom={stmtZoom}>
          <Interactive.Div
            name="Roles Statement Card"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 20,
              opacity: stmtOpacity,
            }}
          >
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 20,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "#2056EE",
                fontWeight: 500,
              }}
            >
              NEW IN 0.2 · MODEL ROLES
            </div>
            <div
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 96,
                fontWeight: 500,
                letterSpacing: "-0.046em",
                color: "#101114",
                lineHeight: 1.04,
                textAlign: "center",
              }}
            >
              Pick a model for every role.
            </div>
          </Interactive.Div>
        </CameraRig>
      ) : (
        <CameraRig zoom={zoom} panX={panX} rotateY={rotateY}>
          <Interactive.Div
            name="Model Roles Cards"
            style={{
              display: "flex",
              alignItems: "stretch",
              justifyContent: "center",
              gap: 32,
              opacity: proofOpacity,
            }}
          >
            {ROLE_CARDS.map((card, idx) => {
              const isFocused = activeIdx === idx;
              const isDimmed = activeIdx !== -1 && !isFocused;

              return (
                <div
                  key={card.role}
                  style={{
                    width: 446,
                    padding: "40px 36px",
                    borderRadius: 28,
                    backgroundColor: "#FFFFFF",
                    border: isFocused
                      ? `1.5px solid ${card.accent}66`
                      : "1px solid rgba(16, 17, 20, 0.08)",
                    boxShadow: isFocused
                      ? `0 4px 12px rgba(16, 17, 20, 0.06), 0 36px 80px -18px ${card.accent}36, 0 18px 36px -12px rgba(16, 17, 20, 0.12)`
                      : "0 2px 6px rgba(16, 17, 20, 0.04), 0 18px 40px -14px rgba(16, 17, 20, 0.09)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 30,
                    opacity: isDimmed ? 0.50 : 1,
                    scale: isFocused ? "1.03" : "1",
                    translate: isFocused ? "0px -8px" : "0px 0px",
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
                        fontSize: 18,
                        letterSpacing: "0.10em",
                        textTransform: "uppercase",
                        color: card.accent,
                        fontWeight: 600,
                      }}
                    >
                      {card.role}
                    </span>
                    <span
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 16,
                        color: card.accent,
                        backgroundColor: `${card.accent}16`,
                        padding: "6px 14px",
                        borderRadius: 999,
                        fontWeight: 500,
                      }}
                    >
                      {card.tag}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
                    <div
                      style={{
                        width: 64,
                        height: 64,
                        borderRadius: 18,
                        backgroundColor: "#F6F6F8",
                        border: "1px solid rgba(16, 17, 20, 0.07)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <ProviderMark
                        provider={card.provider}
                        size={34}
                        lightSurface
                      />
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                      <div
                        style={{
                          fontFamily: FONT_DISPLAY,
                          fontSize: 33,
                          fontWeight: 500,
                          letterSpacing: "-0.03em",
                          color: "#101114",
                          lineHeight: 1.1,
                        }}
                      >
                        {card.model}
                      </div>
                      <div
                        style={{
                          fontFamily: FONT_TEXT,
                          fontSize: 19,
                          color: "#64646A",
                        }}
                      >
                        {card.detail}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </Interactive.Div>
        </CameraRig>
      )}
    </AbsoluteFill>
  );
};
