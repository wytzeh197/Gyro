import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import {
  EASE_IN_OUT,
  EASE_OUT,
  FONT_DISPLAY,
  FONT_MONO,
  FONT_TEXT,
  ProviderMark,
  StudioCursor,
  type ProviderId,
} from "../ui/brand";

/**
 * Scene 2 — Model Roles & Advisor (240 frames / 8.0s)
 * Mirrors the macro-component isolation standard:
 * 1. Brief clean narrative prompt ("Assign the right model to every role.")
 * 2. Full dark Model Roles card emerges on pure obsidian with cobalt hairline glow.
 * 3. Camera pushes gracefully toward the Advisor row as cursor clicks it,
 *    opens the provider popover, and locks in Gemini 4 Neon with an emerald confirmation glow.
 */
export const ModelRolesScene: React.FC = () => {
  const frame = useCurrentFrame();

  // Key interactive moments (scene-local frames):
  // 0..42: Prompt + card reveal
  // 64..92: Cursor glides to Advisor picker (x=1230, y=544)
  // 78..94: Click 1 -> opens popover
  // 98..126: Cursor glides down to "Gemini 4 Neon" option (x=1220, y=698)
  // 124..140: Click 2 -> locks in Gemini 4 Neon + emerald Active glow
  // 145..220: Macro focus & clean hold showing the 4 roles configured
  const popoverOpen = interpolate(frame, [82, 96, 134, 146], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  const advisorSelected = frame >= 127;

  const confirmPulse = interpolate(frame, [126, 146, 195], [0, 1, 0.35], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  const cursorX = interpolate(
    frame,
    [54, 78, 96, 122, 165, 190],
    [1520, 1236, 1236, 1218, 1218, 1390],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_IN_OUT,
    },
  );
  const cursorY = interpolate(
    frame,
    [54, 78, 96, 122, 165, 190],
    [760, 540, 540, 730, 730, 810],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_IN_OUT,
    },
  );
  const cursorOpacity = interpolate(frame, [48, 60, 178, 196], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const click1 = interpolate(frame, [78, 96], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const click2 = interpolate(frame, [124, 142], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const clickProgress = frame < 110 ? click1 : click2;

  const roles: Array<{
    role: string;
    desc: string;
    provider?: ProviderId;
    model: string;
    badge?: string;
    isAdvisor?: boolean;
  }> = [
    {
      role: "Orchestrator",
      desc: "Default model, effort, and speed for new chats",
      provider: "anthropic",
      model: "Claude Opus 5.5",
      badge: "High",
    },
    {
      role: "Advisor",
      desc: "Read-only second opinion via /advisor",
      provider: advisorSelected ? "gemini" : undefined,
      model: advisorSelected ? "Gemini 4 Neon" : "Choose advisor…",
      badge: advisorSelected ? "Active" : undefined,
      isAdvisor: true,
    },
    {
      role: "Workers",
      desc: "Parallel subagents & delegated tasks",
      provider: "openai",
      model: "GPT-6.2 Sol",
      badge: "Fast",
    },
    {
      role: "Reviewers",
      desc: "Independent diff checks in parallel",
      provider: "xai",
      model: "3 models ready",
    },
  ];

  const options: Array<{
    provider: ProviderId;
    name: string;
    meta: string;
    highlight?: boolean;
  }> = [
    { provider: "anthropic", name: "Claude Fable 5.2", meta: "200k · High" },
    {
      provider: "gemini",
      name: "Gemini 4 Neon",
      meta: "1M · Reasoning",
      highlight: true,
    },
    { provider: "openai", name: "GPT-6.2 Astra", meta: "272k · Max" },
  ];

  return (
    <AbsoluteFill
      name="Model Roles Stage"
      style={{
        backgroundColor: "#060607",
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      {/* Subtle cobalt & emerald glow under the hero UI card */}
      <Interactive.Div
        name="Roles Under-Glow"
        style={{
          position: "absolute",
          width: 1120,
          height: 540,
          borderRadius: "50%",
          background: advisorSelected
            ? "radial-gradient(ellipse at 54% 50%, rgba(94, 216, 164, 0.20) 0%, rgba(143, 168, 255, 0.16) 45%, transparent 78%)"
            : "radial-gradient(ellipse at 50% 50%, rgba(143, 168, 255, 0.22) 0%, rgba(32, 86, 238, 0.10) 48%, transparent 78%)",
          filter: "blur(72px)",
          opacity: interpolate(frame, [10, 40], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      />

      {/* Top narrative prompt */}
      <Interactive.Div
        name="Roles Headline"
        style={{
          position: "absolute",
          top: 96,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 14,
          opacity: interpolate(frame, [0, 22], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
          }),
          translate: interpolate(frame, [0, 24], ["0px 20px", "0px 0px"], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
          }),
        }}
      >
        <div
          style={{
            fontFamily: FONT_MONO,
            fontSize: 20,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
            color: "#8FA8FF",
          }}
        >
          MODEL ROLES &amp; ADVISOR
        </div>
        <div
          style={{
            fontFamily: FONT_DISPLAY,
            fontSize: 64,
            fontWeight: 500,
            letterSpacing: "-0.038em",
            color: "#FFFFFF",
            lineHeight: 1.08,
          }}
        >
          Assign the right model to every role.
        </div>
      </Interactive.Div>

      {/* Macro-isolated Model Roles panel */}
      <Interactive.Div
        name="Model Roles Card"
        style={{
          position: "absolute",
          top: 286,
          width: 1120,
          borderRadius: 28,
          backgroundColor: "#121213",
          border: "1px solid rgba(255, 255, 255, 0.13)",
          boxShadow:
            "0 36px 96px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.08)",
          padding: "28px 34px",
          display: "flex",
          flexDirection: "column",
          gap: 14,
          opacity: interpolate(frame, [14, 38], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
          }),
          scale: interpolate(
            frame,
            [14, 42, 74, 150, 215],
            [0.92, 1.0, 1.0, 1.035, 1.015],
            {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_OUT,
              output: "perceptual-scale",
            },
          ),
          translate: interpolate(frame, [14, 40], ["0px 36px", "0px 0px"], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
          }),
        }}
      >
        {/* Card header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            paddingBottom: 14,
            borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
          }}
        >
          <div
            style={{
              fontFamily: FONT_TEXT,
              fontSize: 22,
              fontWeight: 500,
              color: "#A1A1A6",
              letterSpacing: "-0.01em",
            }}
          >
            Settings → Providers →{" "}
            <span style={{ color: "#FFFFFF" }}>Model Roles</span>
          </div>
          <div
            style={{
              fontFamily: FONT_MONO,
              fontSize: 18,
              color: advisorSelected ? "#5ED8A4" : "#8FA8FF",
              backgroundColor: advisorSelected
                ? "rgba(94, 216, 164, 0.12)"
                : "rgba(143, 168, 255, 0.12)",
              padding: "6px 14px",
              borderRadius: 999,
              border: advisorSelected
                ? "1px solid rgba(94, 216, 164, 0.35)"
                : "1px solid rgba(143, 168, 255, 0.25)",
            }}
          >
            {advisorSelected ? "4 roles active" : "3 roles active"}
          </div>
        </div>

        {/* Role rows */}
        {roles.map((item, idx) => {
          const isAdv = Boolean(item.isAdvisor);
          const rowActive =
            isAdv && (popoverOpen > 0.05 || (advisorSelected && confirmPulse > 0.1));
          const borderColor = isAdv
            ? advisorSelected
              ? `rgba(94, 216, 164, ${(0.28 + 0.45 * confirmPulse).toFixed(2)})`
              : popoverOpen > 0.05
                ? "rgba(143, 168, 255, 0.65)"
                : "rgba(255, 255, 255, 0.08)"
            : "rgba(255, 255, 255, 0.07)";

          return (
            <div
              key={item.role}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "20px 24px",
                borderRadius: 18,
                backgroundColor: rowActive ? "#1B1C20" : "#18181A",
                border: `1px solid ${borderColor}`,
                boxShadow:
                  isAdv && advisorSelected
                    ? `0 0 ${Math.round(36 * confirmPulse)}px rgba(94, 216, 164, ${(0.26 * confirmPulse).toFixed(2)})`
                    : isAdv && popoverOpen > 0.05
                      ? "0 0 34px rgba(143, 168, 255, 0.22)"
                      : "none",
                opacity: interpolate(
                  frame,
                  [20 + idx * 5, 36 + idx * 5],
                  [0, 1],
                  {
                    extrapolateLeft: "clamp",
                    extrapolateRight: "clamp",
                    easing: EASE_OUT,
                  },
                ),
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div
                  style={{
                    fontFamily: FONT_TEXT,
                    fontSize: 28,
                    fontWeight: 500,
                    color: "#FFFFFF",
                    letterSpacing: "-0.02em",
                  }}
                >
                  {item.role}
                </div>
                <div
                  style={{
                    fontFamily: FONT_TEXT,
                    fontSize: 20,
                    color: "#8E8E93",
                  }}
                >
                  {item.desc}
                </div>
              </div>

              {/* Right picker pill */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 14,
                  padding: "13px 20px",
                  minWidth: 336,
                  justifyContent: "space-between",
                  borderRadius: 14,
                  backgroundColor: isAdv && advisorSelected ? "#1D2421" : "#242426",
                  border:
                    isAdv && advisorSelected
                      ? "1px solid rgba(94, 216, 164, 0.48)"
                      : isAdv && popoverOpen > 0.05
                        ? "1px solid rgba(143, 168, 255, 0.72)"
                        : "1px solid rgba(255, 255, 255, 0.12)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  {item.provider ? (
                    <ProviderMark provider={item.provider} size={24} />
                  ) : (
                    <div
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: "50%",
                        border: "1.5px dashed rgba(143, 168, 255, 0.65)",
                      }}
                    />
                  )}
                  <span
                    style={{
                      fontFamily: FONT_TEXT,
                      fontSize: 23,
                      fontWeight: 500,
                      color: item.provider ? "#FFFFFF" : "#A1A1A6",
                    }}
                  >
                    {item.model}
                  </span>
                </div>
                {item.badge && (
                  <span
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: 16,
                      fontWeight: 500,
                      padding: "4px 10px",
                      borderRadius: 8,
                      color:
                        item.badge === "Active"
                          ? "#5ED8A4"
                          : item.badge === "Fast"
                            ? "#F4BF5A"
                            : "#C6C6CA",
                      backgroundColor:
                        item.badge === "Active"
                          ? "rgba(94, 216, 164, 0.14)"
                          : item.badge === "Fast"
                            ? "rgba(244, 191, 90, 0.14)"
                            : "rgba(255, 255, 255, 0.08)",
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </Interactive.Div>

      {/* Popover dropdown anchored beneath Advisor pill */}
      {popoverOpen > 0.01 && (
        <div
          style={{
            position: "absolute",
            left: 1098,
            top: 600,
            width: 396,
            borderRadius: 20,
            backgroundColor: "#1B1B1E",
            border: "1px solid rgba(143, 168, 255, 0.42)",
            boxShadow:
              "0 28px 72px rgba(0, 0, 0, 0.84), 0 0 42px rgba(143, 168, 255, 0.18)",
            padding: 12,
            display: "flex",
            flexDirection: "column",
            gap: 6,
            opacity: popoverOpen,
            scale: `${0.94 + 0.06 * popoverOpen}`,
            transformOrigin: "top center",
            zIndex: 20,
          }}
        >
          <div
            style={{
              fontFamily: FONT_MONO,
              fontSize: 14,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "#8E8E93",
              padding: "6px 12px 4px",
            }}
          >
            CONNECTED PROVIDERS
          </div>
          {options.map((opt) => {
            const hovered = Boolean(opt.highlight) && frame >= 106;
            return (
              <div
                key={opt.name}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "13px 14px",
                  borderRadius: 13,
                  backgroundColor: hovered
                    ? "rgba(143, 168, 255, 0.18)"
                    : "transparent",
                  border: hovered
                    ? "1px solid rgba(143, 168, 255, 0.45)"
                    : "1px solid transparent",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <ProviderMark provider={opt.provider} size={22} />
                  <span
                    style={{
                      fontFamily: FONT_TEXT,
                      fontSize: 21,
                      fontWeight: 500,
                      color: "#FFFFFF",
                    }}
                  >
                    {opt.name}
                  </span>
                </div>
                <span
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: 15,
                    color: hovered ? "#C4D3FF" : "#8E8E93",
                  }}
                >
                  {opt.meta}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Stylized Vector Cursor */}
      <StudioCursor
        x={cursorX}
        y={cursorY}
        opacity={cursorOpacity}
        clickProgress={clickProgress}
      />
    </AbsoluteFill>
  );
};
