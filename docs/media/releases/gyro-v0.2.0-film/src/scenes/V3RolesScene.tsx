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
    detail: "Leads planning & edits",
    tag: "High",
    accent: "#D95D39",
  },
  {
    role: "Advisor",
    provider: "gemini",
    model: "Gemini 4 Neon",
    detail: "Read-only /advisor check",
    tag: "/advisor",
    accent: "#2056EE",
  },
  {
    role: "Workers",
    provider: "openai",
    model: "GPT-6.2 Sol",
    detail: "Parallel sub-agents",
    tag: "Fast",
    accent: "#178A5B",
  },
];

/**
 * Act 3 — Model Roles: Symmetrical 3-Card Focus Glide (180 frames / 6.0s)
 * Crystal clear, dead-center balanced composition — ZERO edge clipping!
 * 0..32   : Clean centered reveal of the headline + 3 tactile role cards.
 * 32..68  : Smooth camera focus glides onto Card 1 (Orchestrator).
 * 68..108 : Glides cleanly to dead-center Card 2 (Advisor · Gemini 4 Neon).
 * 108..142: Glides cleanly to Card 3 (Workers · GPT-6.2 Sol).
 * 142..180: Pulls smoothly back to 1.0x showing all three roles in centered harmony.
 */
export const V3RolesScene: React.FC = () => {
  const frame = useCurrentFrame();

  const enterOpacity = interpolate(frame, [0, 18], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_EXPO_OUT,
  });
  const exitOpacity = interpolate(frame, [166, 180], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Active card spotlight index: -1 (overview) -> 0 -> 1 -> 2 -> -1 (overview)
  const activeIdx =
    frame < 28
      ? -1
      : frame < 68
        ? 0
        : frame < 108
          ? 1
          : frame < 142
            ? 2
            : -1;

  // Gentle camera zoom & centered pan tracking smoothly across the 3 symmetrical cards
  const zoom = interpolate(
    frame,
    [0, 26, 46, 86, 124, 156, 180],
    [0.95, 1.0, 1.24, 1.26, 1.24, 1.0, 1.02],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_SMOOTH,
    },
  );

  // Cards are spaced at -468px, 0px, +468px; pan smoothly by +/-260px so the focused card stays comfortably centered
  const panX = interpolate(
    frame,
    [0, 26, 46, 66, 86, 106, 124, 140, 158],
    [0, 0, 290, 290, 0, 0, -290, -290, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_SMOOTH,
    },
  );

  const panY = interpolate(
    frame,
    [0, 26, 46, 140, 158],
    [0, 0, -48, -48, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_SMOOTH,
    },
  );

  const rotateY = interpolate(
    frame,
    [26, 46, 86, 124, 158],
    [0, 5.5, 0, -5.5, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_SMOOTH,
    },
  );

  return (
    <AbsoluteFill
      name="V3 Model Roles Stage"
      style={{ backgroundColor: "#F7F7F5", overflow: "hidden" }}
    >
      <LightStudioBackdrop
        parallaxX={panX}
        parallaxY={panY}
        cobaltIntensity={activeIdx === 1 ? 0.13 : 0.08}
        coralIntensity={activeIdx === 0 ? 0.10 : 0.05}
      />

      <CameraRig zoom={zoom} panX={panX} panY={panY} rotateY={rotateY}>
        <Interactive.Div
          name="Model Roles Trio"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 56,
            opacity: enterOpacity * exitOpacity,
          }}
        >
          {/* Dead-center crystal-clear header */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 12,
            }}
          >
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 18,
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
                fontSize: 64,
                fontWeight: 500,
                letterSpacing: "-0.04em",
                color: "#101114",
                lineHeight: 1.06,
              }}
            >
              Assign the right model to every role.
            </div>
          </div>

          {/* 3 Symmetrical Ceramic White Cards — exact centered geometry */}
          <div
            style={{
              display: "flex",
              alignItems: "stretch",
              justifyContent: "center",
              gap: 32,
            }}
          >
            {ROLE_CARDS.map((card, idx) => {
              const isFocused = activeIdx === idx;
              const isDimmed = activeIdx !== -1 && !isFocused;

              return (
                <div
                  key={card.role}
                  style={{
                    width: 436,
                    padding: "36px 34px",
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
                    gap: 28,
                    opacity: isDimmed ? 0.52 : 1,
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
                        fontSize: 17,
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
                        padding: "5px 13px",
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
                        width: 60,
                        height: 60,
                        borderRadius: 16,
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
                        size={32}
                        lightSurface
                      />
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div
                        style={{
                          fontFamily: FONT_DISPLAY,
                          fontSize: 32,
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
          </div>
        </Interactive.Div>
      </CameraRig>
    </AbsoluteFill>
  );
};
