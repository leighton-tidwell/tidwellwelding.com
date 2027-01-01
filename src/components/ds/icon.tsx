import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BookUser,
  Building2,
  Calendar,
  Camera,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleSlash2,
  Clock,
  DollarSign,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Filter,
  Flag,
  Flame,
  HardHat,
  History,
  Image as ImageIcon,
  Inbox,
  Info,
  ListChecks,
  Lock,
  LockOpen,
  LogOut,
  type LucideIcon,
  Mail,
  MapPin,
  Menu,
  MessageSquare,
  Minus,
  Paperclip,
  Pause,
  Pencil,
  PenOff,
  Phone,
  Play,
  Plus,
  Receipt,
  RotateCcw,
  Ruler,
  Search,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Sun,
  TriangleAlert,
  Truck,
  Upload,
  User,
  UserCheck,
  Users,
  Video,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import type { CSSProperties } from "react";

/**
 * Curated lucide-react set (named imports keep the bundle tree-shakeable).
 * Keys are the kebab-case names the dc files use. Need another icon?
 * Add its import and a row here.
 */
const ICONS = {
  archive: Archive,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  "book-user": BookUser,
  building: Building2,
  calendar: Calendar,
  camera: Camera,
  "chart-column": ChartColumn,
  check: Check,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "chevron-up": ChevronUp,
  "circle-alert": CircleAlert,
  "circle-check": CircleCheck,
  "circle-dashed": CircleDashed,
  "circle-slash-2": CircleSlash2,
  clock: Clock,
  "dollar-sign": DollarSign,
  download: Download,
  "external-link": ExternalLink,
  eye: Eye,
  "file-text": FileText,
  filter: Filter,
  flag: Flag,
  flame: Flame,
  "hard-hat": HardHat,
  history: History,
  image: ImageIcon,
  inbox: Inbox,
  info: Info,
  "list-checks": ListChecks,
  lock: Lock,
  "lock-open": LockOpen,
  "log-out": LogOut,
  mail: Mail,
  "map-pin": MapPin,
  menu: Menu,
  "message-square": MessageSquare,
  minus: Minus,
  paperclip: Paperclip,
  pause: Pause,
  pencil: Pencil,
  "pen-off": PenOff,
  phone: Phone,
  play: Play,
  plus: Plus,
  receipt: Receipt,
  "rotate-ccw": RotateCcw,
  ruler: Ruler,
  search: Search,
  send: Send,
  settings: Settings,
  "shield-check": ShieldCheck,
  "sliders-horizontal": SlidersHorizontal,
  star: Star,
  sun: Sun,
  "triangle-alert": TriangleAlert,
  truck: Truck,
  upload: Upload,
  user: User,
  "user-check": UserCheck,
  users: Users,
  video: Video,
  wrench: Wrench,
  x: X,
  zap: Zap,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export type IconProps = {
  name: IconName;
  /** Pixel size (square). Design uses 16-28. */
  size?: number | string;
  /** 2px at 16-24px, 2.5px above 28px per the design system. */
  strokeWidth?: number;
  /** Defaults to currentColor. */
  color?: string;
  className?: string;
  style?: CSSProperties;
  /** Accessible label; omitted -> decorative (aria-hidden). */
  label?: string;
};

export default function Icon({
  name,
  size = 18,
  strokeWidth = 2,
  color = "currentColor",
  className,
  style,
  label,
}: IconProps) {
  const Glyph = ICONS[name];
  if (!Glyph) return null;
  const px = typeof size === "string" ? parseInt(size, 10) || 18 : size;
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: role is "img" whenever label is set.
    <span
      className={className ? `tsws-icon ${className}` : "tsws-icon"}
      style={{ width: px, height: px, color, ...style }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <Glyph size={px} strokeWidth={strokeWidth} absoluteStrokeWidth />
    </span>
  );
}

export { Icon };
