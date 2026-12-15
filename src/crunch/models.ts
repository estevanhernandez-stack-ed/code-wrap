// A deployment can be named after a client ("acme-prod-gpt5"), and model names go on a card people share. Only a name
// built entirely from words public models use is shown; anything else is grouped under a plain label.
const FAMILY: Record<string, string> = { claude: 'Claude', gpt: 'GPT', codex: 'Codex', gemini: 'Gemini', gemma: 'Gemma', antigravity: 'Antigravity',
  llama: 'Llama', mistral: 'Mistral', mixtral: 'Mixtral', codestral: 'Codestral', devstral: 'Devstral', qwen: 'Qwen', deepseek: 'DeepSeek',
  grok: 'Grok', kimi: 'Kimi', glm: 'GLM', phi: 'Phi', minimax: 'MiniMax', nova: 'Nova' };
const WORDS = new Set(('opus sonnet haiku fable mythos instant sol astra mini nano max pro flash lite ultra preview latest turbo exp experimental '
  + 'thinking auto review spark oss chat high medium low xhigh fast image live audio vision instruct coder code large small plus air it beta').split(' '));
const PROVIDER = new Set('us eu apac global anthropic openai google meta amazon models'.split(' '));
const VERSION = /^(?:[a-z]?\d{1,8}[a-z]{0,2})$/;   // 5, 4o, 120b, 1m, v1, k2, 20251001

export function shownModel(name: string): string {
  if (name === 'unknown') return name;
  const parts = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  while (parts.length && PROVIDER.has(parts[0])) parts.shift();
  const head = parts[0] ?? '';
  const glued = /^([a-z]+)\d/.exec(head)?.[1];   // qwen3, llama4
  const family = FAMILY[head] ?? (glued ? FAMILY[glued] : undefined);
  const reasoning = /^o\d$/.test(head);          // o3, o4-mini
  if (!family && !reasoning) return 'a custom model';
  if (parts.slice(1).every((p) => WORDS.has(p) || VERSION.test(p) || p in FAMILY)) return name;
  return reasoning ? 'a custom model' : `another ${family} model`;
}

/** Tokens per name that may be shown, largest first. */
export function shownModels(tokens: Record<string, number>): [string, number][] {
  const out = new Map<string, number>();
  for (const [m, t] of Object.entries(tokens)) { const k = shownModel(m); out.set(k, (out.get(k) ?? 0) + t); }
  return [...out].sort((a, b) => b[1] - a[1]);
}
