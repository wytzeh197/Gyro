import {
  Blocks,
  FileDiff,
  Folder,
  GitBranch,
  Globe2,
  Layers,
  ListChecks,
  ScrollText,
  SquareTerminal,
} from "./icons";

const icons: Record<string, typeof Blocks> = {
  browser: Globe2,
  memory: ScrollText,
  review: FileDiff,
  files: Folder,
  terminal: SquareTerminal,
  canvas: Layers,
  git: GitBranch,
  "run-test": ListChecks,
};
export function PluginIcon({ id }: { id: string }) {
  const Icon = icons[id] ?? Blocks;
  return (
    <Icon
      className="gyro-plugin-icon"
      aria-hidden="true"
      size={16}
      strokeWidth={1.75}
    />
  );
}
