export type TemplateDesign = {
  slug: string;
  name: string;
  tagline: string;
  background: string;
  accent: string;
  title: string;
  subtitle: string;
  animation: "word-reveal" | "line-reveal" | "fade-in" | "pop";
  visualEffect: "vignette" | "pan-zoom" | "fade";
};

export const CATALOG: readonly TemplateDesign[] = [
  {
    slug: "midnight-rain",
    name: "Midnight Rain",
    tagline: "A thought after dark",
    background: "#111c30",
    accent: "#a8c8e8",
    title: "The rain remembers",
    subtitle: "Even what we chose to forget.",
    animation: "word-reveal",
    visualEffect: "vignette",
  },
  {
    slug: "ancient-wisdom",
    name: "Ancient Wisdom",
    tagline: "A timeless reflection",
    background: "#302718",
    accent: "#ead7a6",
    title: "A quiet mind sees farther",
    subtitle: "Some answers arrive in silence.",
    animation: "line-reveal",
    visualEffect: "pan-zoom",
  },
  {
    slug: "dark-reality",
    name: "Dark Reality",
    tagline: "A sharp observation",
    background: "#191a20",
    accent: "#e9a3a3",
    title: "The truth has no filter",
    subtitle: "Look closer. Then look again.",
    animation: "pop",
    visualEffect: "fade",
  },
  {
    slug: "old-memories",
    name: "Old Memories",
    tagline: "A familiar moment",
    background: "#382d29",
    accent: "#f1d3b2",
    title: "We kept the little things",
    subtitle: "They became everything.",
    animation: "line-reveal",
    visualEffect: "vignette",
  },
  {
    slug: "unspoken-love",
    name: "Unspoken Love",
    tagline: "Words left unsaid",
    background: "#2b1c2a",
    accent: "#f3c3d8",
    title: "I almost told you",
    subtitle: "Maybe you already knew.",
    animation: "word-reveal",
    visualEffect: "pan-zoom",
  },
  {
    slug: "silent-diary",
    name: "Silent Diary",
    tagline: "A private page",
    background: "#1a292a",
    accent: "#b9ded8",
    title: "Dear tomorrow",
    subtitle: "I am learning to begin again.",
    animation: "fade-in",
    visualEffect: "fade",
  },
];
