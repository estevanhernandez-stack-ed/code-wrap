import { it, expect } from 'vitest';
import { shownModel, shownModels } from '../src/crunch/models.js';

it('public model names show as they are', () => {
  for (const m of ['claude-opus-5-5', 'claude-haiku-4-5-20251001', 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'claude-opus-5-5[1m]', 'gpt-6.1-sol', 'gpt-4o',
    'gpt-oss-120b', 'o3', 'o4-mini', 'codex-auto-review', 'antigravity', 'gemini-3.1-pro-preview', 'gemini-2.5-flash', 'qwen3-coder', 'deepseek-r1', 'unknown'])
    expect(shownModel(m), m).toBe(m);
});

it('a name that could hold a client is never shown, wherever the client sits in it', () => {
  for (const m of ['globex-prod-gpt5', 'acme', 'my-finetune', 'ft:gpt-4o:acme::abc', 'gpt-5-acme', 'claude-globex', 'anthropic/claude-opus-5-acme', 'o3-acme', ''])
    expect(shownModel(m).toLowerCase(), m).not.toMatch(/globex|acme|finetune/);
  expect(shownModel('globex-prod-gpt5')).toBe('a custom model');
  expect(shownModel('gpt-5-acme')).toBe('another GPT model');
});

it('hidden names add up under one label, largest first', () => {
  expect(shownModels({ 'acme-a': 5, 'claude-opus-5': 8, 'acme-b': 7 })).toEqual([['a custom model', 12], ['claude-opus-5', 8]]);
});
