// Local context compression: a local model (Ollama, LM Studio…) summarises the
// older part of the mission log, so handoffs to cloud models stay small. Free.

export interface LocalModel {
  baseUrl: string;
  model: string;
  token?: string;
}

/** Ask a local server (Anthropic Messages API, as Ollama/LM Studio/llama.cpp expose) for a completion. */
export async function localComplete(lm: LocalModel, prompt: string, maxTokens = 1200, timeoutMs = 120_000): Promise<string> {
  const base = lm.baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  const r = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': lm.token || 'local',
      Authorization: `Bearer ${lm.token || 'local'}`,
    },
    body: JSON.stringify({ model: lm.model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`local model returned HTTP ${r.status}`);
  const j = (await r.json()) as { content?: { type: string; text?: string }[] };
  const text = (j.content ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('')
    .trim();
  if (!text) throw new Error('local model returned no text');
  return text;
}

export function compressPrompt(previousDigest: string, entries: string): string {
  return [
    'You maintain the running summary of a software mission worked on by several AI models.',
    'Update the summary with the new log entries. Keep: the user’s goals and requests, decisions made, files created or changed (with paths), what works, what failed and why, open problems, and which model did what.',
    'Drop chit-chat and repeated tool noise. Write compact bullet points, at most 350 words. Output only the summary.',
    '',
    previousDigest ? `Current summary:\n${previousDigest}\n` : 'There is no summary yet.\n',
    'New log entries:',
    entries,
  ].join('\n');
}
