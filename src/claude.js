// Claude via de Messages API van Anthropic. De rest van de app rekent in de vorm van OpenAI; hier wordt heen en terug vertaald.
// https://platform.claude.com/docs/en/api/messages
const asInput = (json) => { try { const x = JSON.parse(json || '{}'); return x && typeof x === 'object' && !Array.isArray(x) ? x : {}; } catch { return {}; } };

/** Gesprek → { system, messages }. Berichten van dezelfde afzender gaan samen; toolresultaten horen bij de gebruiker. */
export function toClaude(messages) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const out = [];
  const add = (role, blocks) => {
    if (!blocks.length) return;
    if (out.at(-1)?.role === role) out.at(-1).content.push(...blocks); else out.push({ role, content: [...blocks] });
  };
  const text = (s) => (String(s || '').trim() ? [{ type: 'text', text: String(s) }] : []);
  for (const m of messages) {
    if (m.role === 'user') add('user', text(m.content));
    else if (m.role === 'tool') add('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: String(m.content) }]);
    // Wat Claude zelf stuurde gaat ongewijzigd terug: zijn denkstappen horen bij de tool-aanroep.
    else if (m.role === 'assistant') add('assistant', m.native || [...text(m.content), ...(m.tool_calls || []).map((c) => ({ type: 'tool_use', id: c.id, name: c.function.name, input: asInput(c.function.arguments) }))]);
  }
  if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: [{ type: 'text', text: '[eerder in dit gesprek]' }] }); // bijvoorbeeld na een tip uit zichzelf
  return { system, messages: out };
}

export function claudeRequest(llm, messages, tools) {
  const { system, messages: list } = toClaude(messages);
  return {
    url: `${llm.baseUrl}/v1/messages`,
    headers: { 'x-api-key': llm.apiKey, 'anthropic-version': '2023-06-01' },
    body: { model: llm.model, max_tokens: 8000, messages: list,
      // De uitleg en de tools zijn elke keer gelijk: laten onthouden is sneller en goedkoper.
      ...(system ? { system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] } : {}),
      ...(tools.length ? { tools: tools.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters })) } : {}) },
  };
}
/** Antwoord → bericht in de vorm die de app gebruikt. `native` bewaart het origineel voor de volgende ronde. */
export function fromClaude(data) {
  if (!Array.isArray(data?.content)) return null;
  const calls = data.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
  return { role: 'assistant', content: data.content.filter((b) => b.type === 'text').map((b) => b.text).join(''), native: data.content, ...(calls.length && data.stop_reason === 'tool_use' ? { tool_calls: calls } : {}) };
}
