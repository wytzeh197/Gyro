import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight, Pin, Settings, X } from "./icons";
import { IconButton } from "./primitives/button";
import { Popover } from "./primitives/popup";
import { PluginIcon } from "./plugin-icon";
import {
  normalizePlugins,
  pluginCatalog,
  pluginPins,
  setPluginPins,
  type Plugin,
  type PluginAction,
  type PluginPreferences,
} from "./plugin-catalog";
import { isUserSelectedWorkspacePath } from "./workbench-state";
import { useRemoteWorkspaceSlots } from "./remote-access-context";
import type { IdeContribution } from "./types";

export const ComposerPlugins = createContext<{
  shortcuts: ReactNode;
  open: (trigger: HTMLElement) => void;
} | null>(null);

type Host = {
  preferences?: PluginPreferences;
  contributions: IdeContribution[];
  activePath?: string;
  save: (next: PluginPreferences) => void;
  manage: () => void;
  openView: (view: NonNullable<PluginAction["view"]>) => void;
};
const HostContext = createContext<Host | null>(null);
export const PluginProvider = HostContext.Provider;
type Tab = NonNullable<PluginAction["tab"]>;
type Pane = {
  path?: string;
  paneKey?: string;
  openTab?: (tab: Tab) => void;
  interactive: boolean;
  children: ReactNode;
};

export function PluginChatScope(props: Pane) {
  const host = useContext(HostContext);
  const remote = useRemoteWorkspaceSlots();
  if (!host || !props.interactive || remote.composerWorkspace)
    return <>{props.children}</>;
  return <PluginControls {...props} host={host} />;
}

type Selection = {
  id: string;
  trigger: HTMLElement;
  anchor: HTMLElement;
  fromList?: boolean;
};
const ALL = "plugins";

function PluginControls({
  host,
  path,
  paneKey,
  openTab,
  children,
}: Pane & { host: Host }) {
  const prefs = useMemo(
    () => normalizePlugins(host.preferences),
    [host.preferences],
  );
  const enabled = useMemo(
    () =>
      pluginCatalog(prefs, host.contributions).filter(
        (item) => item.enabled && item.actions.length,
      ),
    [prefs, host.contributions],
  );
  const scope = isUserSelectedWorkspacePath(path) ? path : undefined;
  const ids = pluginPins(prefs, scope);
  const pins = ids.flatMap((id) =>
    enabled.filter((plugin) => plugin.id === id),
  );
  const [selection, select] = useState<Selection>();
  useLayoutEffect(() => select(undefined), [path, paneKey]);
  const current = enabled.find((item) => item.id === selection?.id);
  const panel = useRef<HTMLDivElement>(null);

  function open(id: string, trigger: HTMLElement) {
    const anchor =
      trigger.closest<HTMLElement>(".gyro-chat-composer-dock") ??
      trigger.closest<HTMLElement>(".gyro-composer-shell");
    if (anchor) select({ id, trigger, anchor });
  }
  function togglePin(id: string) {
    host.save(
      setPluginPins(
        prefs,
        scope,
        ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id],
      ),
    );
  }
  function run(action: PluginAction) {
    select(undefined);
    if (action.tab) openTab?.(action.tab);
    else if (action.view && path === host.activePath)
      host.openView(action.view);
  }
  function pinButton(plugin: Plugin) {
    const pinned = ids.includes(plugin.id);
    const label = (pinned ? "Unpin " : "Pin ") + plugin.name;
    return (
      <IconButton
        label={label}
        title={label}
        size="sm"
        aria-pressed={pinned}
        onClick={() => togglePin(plugin.id)}
      >
        <Pin size={14} fill={pinned ? "currentColor" : "none"} />
      </IconButton>
    );
  }
  const shortcuts = (
    <Shortcuts pins={pins} selected={selection?.id} onOpen={open} />
  );
  const inContextRow = selection?.trigger.closest(".gyro-plugin-shortcuts");
  const shell = selection?.trigger.closest(".gyro-composer-shell");
  const offset =
    shell && selection
      ? shell.getBoundingClientRect().left -
        selection.anchor.getBoundingClientRect().left
      : 0;
  return (
    <ComposerPlugins.Provider
      value={{ shortcuts, open: (button) => open(ALL, button) }}
    >
      {children}
      <Popover.Root
        open={Boolean(selection)}
        onOpenChange={(next) => {
          if (!next) select(undefined);
        }}
      >
        {selection && (
          <Popover.Content
            className="gyro-plugin-popup"
            side="top"
            sideOffset={8}
            align={inContextRow ? "end" : "start"}
            alignOffset={inContextRow ? 0 : offset}
            anchor={selection.anchor}
            ref={panel}
            finalFocus={() =>
              selection.trigger.isConnected
                ? selection.trigger
                : selection.anchor.querySelector<HTMLButtonElement>(
                    ".gyro-plugin-shortcuts button:last-child, .gyro-composer-control-context > button",
                  )
            }
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              const items = [
                ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  ".gyro-plugin-command:not(:disabled)",
                ),
              ];
              if (!items.length) return;
              event.preventDefault();
              event.stopPropagation();
              const index = items.findIndex(
                (el) => el === document.activeElement,
              );
              const step = event.key === "ArrowUp" ? -1 : 1;
              items[
                index < 0 && step < 0
                  ? items.length - 1
                  : (index + step + items.length) % items.length
              ]?.focus();
            }}
          >
            <div className="gyro-plugin-head">
              {current && selection.fromList ? (
                <IconButton
                  size="xs"
                  label="Back to plugins"
                  onClick={() => select({ ...selection, id: ALL })}
                >
                  <ChevronLeft size={14} />
                </IconButton>
              ) : null}
              {current && <PluginIcon id={current.id} />}
              <Popover.Title>{current?.name ?? "Plugins"}</Popover.Title>
              {current && pinButton(current)}
              <IconButton
                size="xs"
                label="Close plugins"
                onClick={() => select(undefined)}
              >
                <X size={15} />
              </IconButton>
            </div>
            {current ? (
              <>
                <Popover.Description>{current.description}</Popover.Description>
                {current.actions.map((action) => {
                  const available = action.tab
                    ? Boolean(openTab)
                    : Boolean(scope && scope === host.activePath);
                  return (
                    <button
                      className="gyro-plugin-command"
                      type="button"
                      disabled={!available}
                      key={action.label}
                      onClick={() => run(action)}
                    >
                      {action.label}
                      {!available && <small>Open the workspace first</small>}
                    </button>
                  );
                })}
              </>
            ) : enabled.length ? (
              enabled.map((plugin) => (
                <div key={plugin.id} className="gyro-plugin-option">
                  <button
                    type="button"
                    className="gyro-plugin-command"
                    onClick={() => {
                      select({ ...selection, id: plugin.id, fromList: true });
                      panel.current?.focus();
                    }}
                  >
                    <PluginIcon id={plugin.id} />
                    <span>{plugin.name}</span>
                    <ChevronRight size={13} />
                  </button>
                  {pinButton(plugin)}
                </div>
              ))
            ) : (
              <Popover.Description>
                Install a plugin in Settings to use it here.
              </Popover.Description>
            )}
            <button
              type="button"
              className="gyro-plugin-command is-manage"
              onClick={() => {
                select(undefined);
                host.manage();
              }}
            >
              <Settings size={15} />
              Manage plugins
            </button>
          </Popover.Content>
        )}
      </Popover.Root>
    </ComposerPlugins.Provider>
  );
}

// This absolute group uses only space left over by the actual folder and branch chips.
function Shortcuts({
  pins,
  selected,
  onOpen,
}: {
  pins: Plugin[];
  selected?: string;
  onOpen: (id: string, trigger: HTMLElement) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(0);
  useLayoutEffect(() => {
    const row = ref.current?.parentElement,
      workspace = ref.current?.previousElementSibling;
    if (!row || !workspace) return;
    const measure = () => {
      const room =
        row.getBoundingClientRect().right -
        workspace.getBoundingClientRect().right;
      setCapacity(Math.max(0, Math.floor((room - 20) / 30)));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(workspace);
    measure();
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="gyro-plugin-shortcuts"
      role="group"
      aria-label="Project plugins"
    >
      {capacity > 0 &&
        [...pins.slice(0, capacity - 1), { id: ALL, name: "Plugins" }].map(
          ({ id, name }) => (
            <IconButton
              key={id}
              size="sm"
              label={name}
              title={name}
              aria-haspopup="dialog"
              aria-expanded={selected === id}
              onClick={(e) => onOpen(id, e.currentTarget)}
            >
              <PluginIcon id={id} />
            </IconButton>
          ),
        )}
    </div>
  );
}
