import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import {
  EASE_OUT,
  FONT_DISPLAY,
  FONT_MONO,
  FONT_TEXT,
  GyroMark,
  ProviderMark,
  THEME_PRESETS,
} from "../ui/brand";

/**
 * Scene 5 — Refreshed Workbench, Live Usage & 12-Preset Theme Engine (210 frames / 7.0s)
 * Shows the complete real Gyro v0.2.0 desktop workbench (grounded in after-chat/after-thread)
 * with the new Live Context & Plan Usage Popover, then shifts smoothly across real
 * Theme Engine presets: Gyro Dark -> Tokyo Night -> Catppuccin -> Gyro Light!
 */
export const ThemesUsageScene: React.FC = () => {
  const frame = useCurrentFrame();

  // Preset step timing:
  // 0..84   : Gyro Dark (with Live Usage Popover rising at frame 32..80)
  // 84..116 : Tokyo Night
  // 116..148: Catppuccin
  // 148..210: Gyro Light (crisp high-contrast payoff!)
  const presetIndex =
    frame < 84 ? 0 : frame < 116 ? 1 : frame < 148 ? 2 : 3;
  const theme = THEME_PRESETS[presetIndex];
  const isLight = theme.mode === "light";

  const usagePopover = interpolate(frame, [28, 44, 78, 92], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  // Subtle flash pulse when switching theme
  const switchFrame =
    presetIndex === 1 ? 84 : presetIndex === 2 ? 116 : presetIndex === 3 ? 148 : -100;
  const switchBump =
    presetIndex > 0
      ? interpolate(frame, [switchFrame, switchFrame + 14], [0.985, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_OUT,
        })
      : 1;

  return (
    <AbsoluteFill
      name="Themes and Usage Stage"
      style={{
        backgroundColor: "#060607",
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      {/* Dynamic theme-colored ambient glow behind the desktop window */}
      <Interactive.Div
        name="Theme Ambient Halo"
        style={{
          position: "absolute",
          width: 1460,
          height: 760,
          borderRadius: "50%",
          background: isLight
            ? "radial-gradient(ellipse at 50% 54%, rgba(255, 255, 255, 0.24) 0%, rgba(143, 168, 255, 0.16) 46%, transparent 78%)"
            : `radial-gradient(ellipse at 50% 54%, ${theme.accent}36 0%, ${theme.attention}18 50%, transparent 78%)`,
          filter: "blur(76px)",
          opacity: interpolate(frame, [0, 24], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      />

      {/* Top headline + live Theme Engine pill strip */}
      <Interactive.Div
        name="Themes Header"
        style={{
          position: "absolute",
          top: 76,
          width: 1380,
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          gap: 32,
          opacity: interpolate(frame, [0, 20], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
          }),
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div
            style={{
              fontFamily: FONT_MONO,
              fontSize: 18,
              letterSpacing: "0.14em",
              textTransform: "uppercase",
              color: theme.accent,
            }}
          >
            {presetIndex === 0
              ? "LIVE CONTEXT & PLAN USAGE"
              : "SEED-BASED THEME ENGINE · 12 PRESETS"}
          </div>
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 48,
              fontWeight: 500,
              letterSpacing: "-0.036em",
              color: "#FFFFFF",
              lineHeight: 1.08,
              whiteSpace: "nowrap",
            }}
          >
            {presetIndex === 0
              ? "Every token and limit in sight."
              : "Twelve themes. Instant shift."}
          </div>
        </div>

        {/* Floating preset switcher chips */}
        <div
          style={{
            display: "flex",
            gap: 6,
            padding: 6,
            borderRadius: 999,
            backgroundColor: "#141416",
            border: "1px solid rgba(255, 255, 255, 0.12)",
            flexShrink: 0,
          }}
        >
          {THEME_PRESETS.map((p, idx) => {
            const active = idx === presetIndex;
            return (
              <div
                key={p.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "9px 16px",
                  borderRadius: 999,
                  backgroundColor: active
                    ? "rgba(255, 255, 255, 0.14)"
                    : "transparent",
                  border: active
                    ? `1px solid ${p.accent}88`
                    : "1px solid transparent",
                  whiteSpace: "nowrap",
                }}
              >
                <div
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: "50%",
                    backgroundColor: p.accent,
                    boxShadow: active ? `0 0 10px ${p.accent}` : "none",
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontFamily: FONT_TEXT,
                    fontSize: 17,
                    fontWeight: active ? 600 : 400,
                    color: active ? "#FFFFFF" : "#8E8E93",
                    whiteSpace: "nowrap",
                  }}
                >
                  {p.label}
                </span>
              </div>
            );
          })}
        </div>
      </Interactive.Div>

      {/* Real Gyro v0.2.0 macOS Desktop Window */}
      <Interactive.Div
        name="Gyro Desktop Workbench"
        style={{
          position: "absolute",
          top: 224,
          width: 1380,
          height: 776,
          borderRadius: 24,
          backgroundColor: theme.app,
          border: `1px solid ${theme.border}`,
          boxShadow: isLight
            ? "0 42px 110px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255,255,255,0.45)"
            : "0 42px 110px rgba(0, 0, 0, 0.85)",
          display: "flex",
          overflow: "hidden",
          opacity: interpolate(frame, [6, 26], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
          }),
          scale: `${(
            interpolate(frame, [6, 30], [0.95, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_OUT,
            }) * switchBump
          ).toFixed(4)}`,
        }}
      >
        {/* Left Sidebar matching Gyro v0.2.0 */}
        <div
          style={{
            width: 300,
            backgroundColor: theme.sidebar,
            borderRight: `1px solid ${theme.border}`,
            padding: "20px 18px",
            display: "flex",
            flexDirection: "column",
            gap: 18,
          }}
        >
          {/* macOS traffic lights + mode toggle */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", gap: 8 }}>
              <div style={{ width: 12, height: 12, borderRadius: "50%", backgroundColor: "#FF5F57" }} />
              <div style={{ width: 12, height: 12, borderRadius: "50%", backgroundColor: "#FEBC2E" }} />
              <div style={{ width: 12, height: 12, borderRadius: "50%", backgroundColor: "#28C840" }} />
            </div>
            <div
              style={{
                display: "flex",
                gap: 4,
                padding: 4,
                borderRadius: 10,
                backgroundColor: theme.surface,
                border: `1px solid ${theme.border}`,
                fontFamily: FONT_MONO,
                fontSize: 13,
                color: theme.text,
              }}
            >
              <span
                style={{
                  padding: "3px 10px",
                  borderRadius: 7,
                  backgroundColor: isLight
                    ? "rgba(0,0,0,0.07)"
                    : "rgba(255,255,255,0.10)",
                }}
              >
                Chat
              </span>
              <span style={{ padding: "3px 10px", color: theme.muted }}>
                {"</>"}
              </span>
            </div>
          </div>

          {/* Primary nav items */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div
              style={{
                padding: "9px 12px",
                borderRadius: 10,
                fontFamily: FONT_TEXT,
                fontSize: 18,
                fontWeight: 500,
                color: theme.text,
              }}
            >
              + &nbsp;New session
            </div>
            <div
              style={{
                padding: "9px 12px",
                borderRadius: 10,
                fontFamily: FONT_TEXT,
                fontSize: 18,
                color: theme.muted,
              }}
            >
              ▤ &nbsp;Artifacts
            </div>
          </div>

          {/* Projects list */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
            <div
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 15,
                fontWeight: 500,
                color: theme.muted,
                padding: "0 12px",
              }}
            >
              Projects
            </div>
            <div
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 18,
                fontWeight: 600,
                color: theme.text,
                padding: "4px 12px",
              }}
            >
              ▾ &nbsp;aurora
            </div>
            {[
              { provider: "anthropic" as const, title: "Bound the sync queue…", active: true },
              { provider: "openai" as const, title: "Fix flaky editor file t…", active: false },
              { provider: "gemini" as const, title: "Audit provider argu…", active: false },
            ].map((row) => (
              <div
                key={row.title}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "10px 12px",
                  borderRadius: 11,
                  backgroundColor: row.active ? theme.surface : "transparent",
                  border: row.active
                    ? `1px solid ${theme.border}`
                    : "1px solid transparent",
                }}
              >
                <ProviderMark
                  provider={row.provider}
                  size={18}
                  lightSurface={isLight}
                />
                <span
                  style={{
                    fontFamily: FONT_TEXT,
                    fontSize: 17,
                    fontWeight: row.active ? 500 : 400,
                    color: row.active ? theme.text : theme.muted,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                  }}
                >
                  {row.title}
                </span>
              </div>
            ))}
          </div>

          {/* Footer status */}
          <div
            style={{
              marginTop: "auto",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              paddingTop: 14,
              borderTop: `1px solid ${theme.border}`,
            }}
          >
            <span style={{ fontFamily: FONT_TEXT, fontSize: 16, color: theme.muted }}>
              Settings
            </span>
            <span
              style={{
                fontFamily: FONT_MONO,
                fontSize: 15,
                color: theme.added,
                backgroundColor: `${theme.added}1E`,
                padding: "5px 12px",
                borderRadius: 999,
              }}
            >
              ● Ready
            </span>
          </div>
        </div>

        {/* Main Chat Surface */}
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            padding: "24px 44px 28px",
            position: "relative",
          }}
        >
          {/* Topbar */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              paddingBottom: 18,
              borderBottom: `1px solid ${theme.border}`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <GyroMark size={22} color={theme.text} />
              <span
                style={{
                  fontFamily: FONT_TEXT,
                  fontSize: 20,
                  fontWeight: 600,
                  color: theme.text,
                }}
              >
                Bound the sync queue retries
              </span>
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "7px 14px",
                borderRadius: 12,
                backgroundColor: theme.surface,
                border: `1px solid ${theme.border}`,
                fontFamily: FONT_MONO,
                fontSize: 16,
              }}
            >
              <span style={{ color: theme.added }}>+73</span>
              <span style={{ color: theme.removed }}>−6</span>
              <span style={{ color: theme.muted }}>main</span>
            </div>
          </div>

          {/* Conversation content */}
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              gap: 22,
              paddingTop: 28,
            }}
          >
            {/* User prompt bubble */}
            <div
              style={{
                alignSelf: "flex-end",
                maxWidth: 660,
                padding: "18px 24px",
                borderRadius: 20,
                backgroundColor: theme.surface,
                border: `1px solid ${theme.border}`,
                fontFamily: FONT_TEXT,
                fontSize: 21,
                color: theme.text,
                lineHeight: 1.45,
              }}
            >
              The sync queue retries forever on 503. Add bounded backoff and
              verify it with a second opinion.
            </div>

            {/* Agent reply + Edited files card */}
            <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 740 }}>
              <div
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 15,
                  color: theme.muted,
                }}
              >
                Worked for 42s · Advisor consulted (Gemini 4 Neon)
              </div>
              <div
                style={{
                  fontFamily: FONT_TEXT,
                  fontSize: 22,
                  color: theme.text,
                  lineHeight: 1.5,
                }}
              >
                Done. <code style={{ fontFamily: FONT_MONO, color: theme.accent }}>drain()</code>{" "}
                now caps at 5 attempts with exponential backoff and full test
                coverage.
              </div>

              <div
                style={{
                  borderRadius: 18,
                  backgroundColor: theme.surface,
                  border: `1px solid ${theme.border}`,
                  padding: "18px 22px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingBottom: 8,
                    borderBottom: `1px solid ${theme.border}`,
                  }}
                >
                  <span
                    style={{
                      fontFamily: FONT_TEXT,
                      fontSize: 19,
                      fontWeight: 600,
                      color: theme.text,
                    }}
                  >
                    Edited 3 files
                  </span>
                  <span
                    style={{
                      fontFamily: FONT_TEXT,
                      fontSize: 16,
                      fontWeight: 500,
                      padding: "6px 14px",
                      borderRadius: 999,
                      backgroundColor: `${theme.accent}22`,
                      color: theme.accent,
                    }}
                  >
                    Review changes
                  </span>
                </div>
                {[
                  { file: "src/sync.ts", add: "+18", del: "−4" },
                  { file: "src/sync.test.ts", add: "+42", del: "−0" },
                  { file: "src/queue/backoff.ts", add: "+13", del: "−2" },
                ].map((f) => (
                  <div
                    key={f.file}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontFamily: FONT_MONO,
                      fontSize: 17,
                    }}
                  >
                    <span style={{ color: theme.text }}>{f.file}</span>
                    <span style={{ display: "flex", gap: 10 }}>
                      <span style={{ color: theme.added }}>{f.add}</span>
                      <span style={{ color: theme.removed }}>{f.del}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Floating Live Context & Plan Usage Popover above composer */}
          {usagePopover > 0.01 && (
            <div
              style={{
                position: "absolute",
                right: 172,
                bottom: 130,
                width: 350,
                borderRadius: 20,
                backgroundColor: "#19191B",
                border: "1px solid rgba(143, 168, 255, 0.38)",
                boxShadow:
                  "0 24px 64px rgba(0, 0, 0, 0.78), 0 0 36px rgba(143, 168, 255, 0.16)",
                padding: "20px 22px",
                display: "flex",
                flexDirection: "column",
                gap: 14,
                opacity: usagePopover,
                translate: `0px ${((1 - usagePopover) * 14).toFixed(1)}px`,
                zIndex: 15,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span
                  style={{
                    fontFamily: FONT_TEXT,
                    fontSize: 17,
                    fontWeight: 600,
                    color: "#FFFFFF",
                  }}
                >
                  Context window
                </span>
                <span
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: 15,
                    color: "#8FA8FF",
                  }}
                >
                  240k / 1M · 24%
                </span>
              </div>
              <div
                style={{
                  height: 7,
                  borderRadius: 999,
                  backgroundColor: "rgba(255,255,255,0.09)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: "24%",
                    height: "100%",
                    borderRadius: 999,
                    backgroundColor: "#8FA8FF",
                  }}
                />
              </div>

              <div
                style={{
                  height: 1,
                  backgroundColor: "rgba(255,255,255,0.08)",
                }}
              />

              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span
                  style={{
                    fontFamily: FONT_TEXT,
                    fontSize: 17,
                    fontWeight: 600,
                    color: "#FFFFFF",
                  }}
                >
                  5-hour plan window
                </span>
                <span
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: 15,
                    color: "#5ED8A4",
                  }}
                >
                  82% left
                </span>
              </div>
              <div
                style={{
                  height: 7,
                  borderRadius: 999,
                  backgroundColor: "rgba(255,255,255,0.09)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: "82%",
                    height: "100%",
                    borderRadius: 999,
                    backgroundColor: "#5ED8A4",
                  }}
                />
              </div>
              <div
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 13,
                  color: "#8E8E93",
                }}
              >
                Live from provider stream · resets in 3h 14m
              </div>
            </div>
          )}

          {/* Composer bar at bottom */}
          <div
            style={{
              marginTop: "auto",
              borderRadius: 20,
              backgroundColor: theme.surface,
              border: `1px solid ${theme.border}`,
              padding: "16px 22px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
              <span
                style={{
                  fontFamily: FONT_TEXT,
                  fontSize: 18,
                  color: theme.muted,
                }}
              >
                Ask for Approval ▾
              </span>
              <span
                style={{
                  fontFamily: FONT_TEXT,
                  fontSize: 19,
                  color: theme.muted,
                  opacity: 0.72,
                }}
              >
                Describe a task or run /advisor…
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
              {/* Live circular context ring */}
              <svg width="24" height="24" viewBox="0 0 24 24">
                <circle
                  cx="12"
                  cy="12"
                  r="9"
                  fill="none"
                  stroke={theme.border}
                  strokeWidth="2.5"
                />
                <circle
                  cx="12"
                  cy="12"
                  r="9"
                  fill="none"
                  stroke={theme.accent}
                  strokeWidth="2.5"
                  strokeDasharray="56.5"
                  strokeDashoffset="42"
                  transform="rotate(-90 12 12)"
                />
              </svg>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <ProviderMark
                  provider="anthropic"
                  size={20}
                  lightSurface={isLight}
                />
                <span
                  style={{
                    fontFamily: FONT_TEXT,
                    fontSize: 18,
                    fontWeight: 500,
                    color: theme.text,
                  }}
                >
                  Claude Opus 5.5
                </span>
              </div>
              <span
                style={{
                  fontFamily: FONT_TEXT,
                  fontSize: 17,
                  color: theme.muted,
                }}
              >
                High ▾
              </span>
            </div>
          </div>
        </div>
      </Interactive.Div>
    </AbsoluteFill>
  );
};
