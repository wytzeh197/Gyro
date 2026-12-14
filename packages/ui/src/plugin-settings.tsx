import { useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Blocks,
  Check,
  Pin,
  Plus,
  Search,
  Trash2,
} from "./icons";
import { Button, IconButton } from "./primitives/button";
import { SettingsSection } from "./settings-presentation";
import {
  SettingsEmptyState,
  SettingsGroup,
  SettingsRow,
  SettingsSegmented,
  SettingsSwitch,
} from "./settings-controls";
import { parsedLocalIdeContribution } from "./local-contribution";
import {
  normalizePlugins,
  pluginCatalog,
  pluginPins,
  setPluginPins,
  updatePlugin,
  type Plugin,
  type PluginPreferences,
} from "./plugin-catalog";
import { PluginIcon } from "./plugin-icon";
import type { IdeContribution } from "./types";

type Page = "Discover" | "Installed" | "Composer" | "Permissions";
const pages: Page[] = ["Discover", "Installed", "Composer", "Permissions"];

type Props = {
  preferences?: PluginPreferences;
  contributions?: IdeContribution[];
  path?: string;
  onChange?: (value: PluginPreferences) => void;
  onRegister?: (plugin: IdeContribution) => void;
  onToggle?: (id: string, enabled: boolean) => void;
  onRemove?: (id: string) => void;
};

export function PluginSettings({
  preferences,
  contributions = [],
  path,
  onChange,
  onRegister,
  onToggle,
  onRemove,
}: Props) {
  const [page, setPage] = useState<Page>("Discover");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [remove, setRemove] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const prefs = useMemo(() => normalizePlugins(preferences), [preferences]);
  const catalog = pluginCatalog(prefs, contributions);
  const installed = catalog.filter((item) => item.installed);
  const pins = pluginPins(prefs, path);
  const project = path?.split("/").filter(Boolean).at(-1);
  const scope = project ? "in " + project : "by default";
  const available = installed.filter((item) => item.actions.length);
  const pinned = pins.flatMap((id) =>
    available.filter((item) => item.id === id),
  );
  const move = (id: string, delta: number) => {
    const next = [...pins],
      from = next.indexOf(id);
    const target = pinned.findIndex((item) => item.id === id) + delta;
    const dest = pinned[target];
    if (from < 0 || !dest) return;
    next.splice(from, 1);
    next.splice(pins.indexOf(dest.id), 0, id);
    onChange?.(setPluginPins(prefs, path, next));
  };
  function navigate(next: Page) {
    setPage(next);
    setRemove(undefined);
    setError("");
    setNotice("");
    setQuery("");
  }
  async function installManifest(file: File) {
    setError("");
    setNotice("");
    try {
      if (file.size > 1024 * 1024)
        throw new Error("Choose a manifest smaller than 1 MB.");
      const plugin = parsedLocalIdeContribution(
        JSON.parse(await file.text()),
        file.name,
      );
      if (contributions.some((item) => item.id === plugin.id))
        throw new Error(
          "A plugin with this ID is already installed. Remove it before installing another version.",
        );
      onRegister?.(plugin);
      navigate("Installed");
      setNotice(
        plugin.label + " is off. Review its permissions before enabling it.",
      );
    } catch (cause) {
      setError(
        cause instanceof SyntaxError
          ? "Choose a valid JSON plugin manifest."
          : cause instanceof Error
            ? cause.message
            : "Could not read the manifest.",
      );
    }
  }
  function toggle(plugin: Plugin, enabled: boolean) {
    if (plugin.local) onToggle?.(plugin.local.id, enabled);
    else
      onChange?.(
        updatePlugin(prefs, plugin.id, enabled ? "enable" : "disable"),
      );
    setNotice("");
  }
  function pinControl(item: Plugin) {
    const active = pins.includes(item.id);
    const label = (active ? "Unpin " : "Pin ") + item.name + " " + scope;
    return (
      <IconButton
        size="sm"
        label={label}
        title={label}
        aria-pressed={active}
        disabled={!onChange || (!active && !item.enabled)}
        onClick={() => {
          const next = active
            ? pins.filter((id) => id !== item.id)
            : [...pins, item.id];
          onChange?.(setPluginPins(prefs, path, next));
          setNotice(
            item.name + (active ? " unpinned " : " pinned ") + scope + ".",
          );
        }}
      >
        <Pin size={15} fill={active ? "currentColor" : "none"} />
      </IconButton>
    );
  }
  function row(item: Plugin) {
    const index = pinned.findIndex((p) => p.id === item.id);
    const isLocal = Boolean(item.local);
    let detail = item.description;
    if (page === "Permissions") {
      detail = item.access;
      if (item.local) {
        detail +=
          " Declared permissions — " +
          (item.local.permissions.join(", ") || "none") +
          ".";
      }
    } else if (page === "Composer" && !item.enabled)
      detail = "Disabled. Enable this plugin in Installed.";
    else if (isLocal)
      detail =
        "Local · " +
        detail +
        (item.actions.length ? "" : " · No supported actions");
    return (
      <SettingsRow
        key={item.id}
        icon={<PluginIcon id={item.id} />}
        label={item.name}
        detail={detail}
      >
        <div className="gyro-plugin-actions">
          {page === "Discover" ? (
            item.installed ? (
              <>
                <span>
                  <Check size={14} />
                  {item.enabled ? "Installed" : "Disabled"}
                </span>
                {pinControl(item)}
              </>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                disabled={!onChange}
                aria-label={"Install " + item.name}
                onClick={() => {
                  onChange?.(updatePlugin(prefs, item.id, "install"));
                  setNotice(
                    item.name +
                      " installed. Pin it to show it beside the workspace controls.",
                  );
                }}
              >
                Install
              </Button>
            )
          ) : page === "Composer" ? (
            <>
              {index >= 0 && (
                <>
                  <IconButton
                    size="sm"
                    label={"Move " + item.name + " up"}
                    disabled={!onChange || index === 0}
                    onClick={() => move(item.id, -1)}
                  >
                    <ArrowUp size={14} />
                  </IconButton>
                  <IconButton
                    size="sm"
                    label={"Move " + item.name + " down"}
                    disabled={!onChange || index === pinned.length - 1}
                    onClick={() => move(item.id, 1)}
                  >
                    <ArrowDown size={14} />
                  </IconButton>
                </>
              )}
              {pinControl(item)}
            </>
          ) : remove === item.id && page === "Installed" ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setRemove(undefined)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="destructive-outline"
                aria-label={"Confirm uninstall " + item.name}
                onClick={() => {
                  if (item.local) onRemove?.(item.local.id);
                  onChange?.(updatePlugin(prefs, item.id, "remove"));
                  setRemove(undefined);
                  setNotice(item.name + " uninstalled.");
                }}
              >
                Uninstall
              </Button>
            </>
          ) : (
            <>
              {page === "Installed" && (
                <>
                  {item.actions.length > 0 && pinControl(item)}
                  <IconButton
                    label={"Uninstall " + item.name}
                    title="Uninstall"
                    size="sm"
                    disabled={isLocal ? !onRemove : !onChange}
                    onClick={() => setRemove(item.id)}
                  >
                    <Trash2 size={15} />
                  </IconButton>
                </>
              )}
              <SettingsSwitch
                label={"Enable " + item.name}
                checked={item.enabled}
                disabled={isLocal ? !onToggle : !onChange}
                onChange={(value) => toggle(item, value)}
              />
            </>
          )}
        </div>
      </SettingsRow>
    );
  }
  const matches = catalog.filter(
    (item) =>
      !item.local &&
      [item.name, item.description]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const unpinned = available.filter((item) => !pins.includes(item.id));
  return (
    <SettingsSection
      title="Plugins"
      description="Add tools to Gyro and choose which ones appear in the composer."
      actions={
        <>
          <Button
            size="sm"
            variant="secondary"
            disabled={!onRegister}
            leading={<Plus size={14} />}
            onClick={() => input.current?.click()}
          >
            Install from manifest
          </Button>
          <input
            ref={input}
            hidden
            type="file"
            aria-label="Choose plugin manifest"
            accept=".json,.gyro-extension"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void installManifest(file);
            }}
          />
        </>
      }
    >
      <div className="gyro-plugin-nav">
        <SettingsSegmented
          label="Plugin settings"
          options={pages.map((value) => ({ value, label: value }))}
          value={page}
          onChange={navigate}
        />
        {page === "Discover" && (
          <label className="gyro-settings-shortcut-search">
            <Search size={15} />
            <input
              aria-label="Search plugins"
              type="search"
              placeholder="Search plugins"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        )}
      </div>
      {error && (
        <p className="gyro-settings-page-status" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p
          className={
            page === "Installed" ? "gyro-plugin-notice" : "gyro-sr-only"
          }
          role="status"
        >
          {notice}
        </p>
      )}
      {page === "Discover" ? (
        <SettingsGroup label="Built into Gyro" collapsible={false}>
          {matches.length ? (
            matches.map(row)
          ) : (
            <SettingsEmptyState
              icon={<Search />}
              title="No matching plugins"
              description="Try another name or clear the search."
            >
              <Button size="sm" onClick={() => setQuery("")}>
                Clear search
              </Button>
            </SettingsEmptyState>
          )}
        </SettingsGroup>
      ) : !installed.length ? (
        <SettingsEmptyState
          icon={<Blocks />}
          title="No plugins installed"
          description="Choose a built-in tool or install a local manifest."
        >
          <Button size="sm" onClick={() => navigate("Discover")}>
            Discover plugins
          </Button>
        </SettingsEmptyState>
      ) : page === "Composer" ? (
        <>
          <SettingsGroup
            label={project ? "Pinned in " + project : "Default pins"}
            description="Shortcuts appear in this order when space allows. All enabled tools stay available in + → Plugins."
            collapsible={false}
          >
            {pinned.length ? (
              pinned.map(row)
            ) : (
              <p className="gyro-plugin-notice">
                No shortcuts pinned. Use the pin beside an enabled plugin.
              </p>
            )}
          </SettingsGroup>
          {!!unpinned.length && (
            <SettingsGroup label="Other plugins" collapsible={false}>
              {unpinned.map(row)}
            </SettingsGroup>
          )}
        </>
      ) : (
        <SettingsGroup
          label={page === "Installed" ? "Installed plugins" : "Plugin access"}
          collapsible={false}
          description={
            page === "Installed"
              ? "Turn plugins on or off across Gyro. Pins apply " + scope + "."
              : "Switch off a plugin to remove its shortcuts. Local manifests can only open supported workspace views."
          }
        >
          {installed.map(row)}
        </SettingsGroup>
      )}
    </SettingsSection>
  );
}
