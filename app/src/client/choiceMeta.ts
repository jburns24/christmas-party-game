export interface ChoiceTheme {
  letter: string;
  symbol: string;
  className: string;
}

export const CHOICE_THEMES: readonly ChoiceTheme[] = [
  { letter: "A", symbol: "★", className: "choice-a" },
  { letter: "B", symbol: "❄", className: "choice-b" },
  { letter: "C", symbol: "✦", className: "choice-c" },
  { letter: "D", symbol: "◆", className: "choice-d" },
  { letter: "E", symbol: "❖", className: "choice-e" },
  { letter: "F", symbol: "✧", className: "choice-f" },
] as const;

export function getChoiceTheme(index: number): ChoiceTheme {
  return CHOICE_THEMES[index % CHOICE_THEMES.length]!;
}
