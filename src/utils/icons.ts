import {
  Bell,
  Brush,
  Clock,
  createIcons,
  Globe,
  Palette,
  Pause,
  Play,
  RotateCw,
  Settings,
  X,
} from 'lucide';

const icons = { Bell, Brush, Clock, Globe, Palette, Pause, Play, RotateCw, Settings, X };

/** Render a newly mounted subtree without replacing icons owned by other components. */
export function renderIcons(root: HTMLElement): void {
  createIcons({ icons, root });
}
