import { describe, expect, it } from 'vitest';
import {
  MESSAGE_TEXT_MAX,
  createSavedReplyRequestSchema,
  fillSavedReply,
  updateSavedReplyRequestSchema,
} from '../src';

const create = (over: Record<string, unknown> = {}) =>
  createSavedReplyRequestSchema.safeParse({
    shortcut: 'thanks',
    body: 'Thank you!',
    scope: 'shared',
    ...over,
  });

describe('saved reply requests (M1-21)', () => {
  it('normalises the shortcut: trims, drops a leading "/", lower case', () => {
    expect(create({ shortcut: '  /Thanks-2 ' }).data?.shortcut).toBe('thanks-2');
  });

  it.each([
    ['', 'Enter a shortcut.'],
    ['two words', 'Use letters, numbers'],
    ['-dash', 'Use letters, numbers'],
    ['a'.repeat(33), 'Keep the shortcut to 32'],
  ])('refuses the shortcut %j', (shortcut, message) => {
    const result = create({ shortcut });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain(message);
  });

  it('accepts the two variables, with or without spaces in the braces', () => {
    expect(create({ body: 'Hi {{contact.first_name}}, {{ agent.name }} here.' }).success).toBe(
      true,
    );
  });

  it('refuses an unknown variable and says which ones exist', () => {
    const result = create({ body: 'Hi {{contact.name}}' });
    expect(result.error?.issues[0]?.message).toBe(
      '"{{contact.name}}" is not a variable. Use {{contact.first_name}} or {{agent.name}}.',
    );
  });

  it('refuses an empty or over-long body, an unknown scope and unknown fields', () => {
    expect(create({ body: '   ' }).success).toBe(false);
    expect(create({ body: 'x'.repeat(MESSAGE_TEXT_MAX + 1) }).success).toBe(false);
    expect(create({ scope: 'team' }).success).toBe(false);
    expect(create({ ownerMembershipId: 'x' }).success).toBe(false);
  });

  it('an update changes the shortcut or the text, never the scope', () => {
    expect(updateSavedReplyRequestSchema.safeParse({ body: 'New text' }).success).toBe(true);
    expect(updateSavedReplyRequestSchema.safeParse({}).success).toBe(false);
    expect(updateSavedReplyRequestSchema.safeParse({ scope: 'personal' }).success).toBe(false);
  });
});

describe('fillSavedReply (M1-21)', () => {
  it('fills the contact first name and the agent name', () => {
    expect(
      fillSavedReply('Hi {{contact.first_name}}, {{ agent.name }} here.', {
        contactName: '  Meera  Iyer ',
        agentName: 'Asha Agent',
      }),
    ).toBe('Hi Meera, Asha Agent here.');
  });

  it('fills every occurrence', () => {
    expect(fillSavedReply('{{agent.name}} / {{agent.name}}', { agentName: 'Ravi' })).toBe(
      'Ravi / Ravi',
    );
  });

  it('leaves a variable as typed when its value is not known', () => {
    expect(fillSavedReply('Hi {{contact.first_name}},', { contactName: null })).toBe(
      'Hi {{contact.first_name}},',
    );
    expect(fillSavedReply('Hi {{contact.first_name}},', { contactName: '   ' })).toBe(
      'Hi {{contact.first_name}},',
    );
    // No profile name: the contact is named by its phone number.
    expect(fillSavedReply('Hi {{contact.first_name}},', { contactName: '+919812345678' })).toBe(
      'Hi {{contact.first_name}},',
    );
    expect(fillSavedReply('Hi {{contact.first_name}},', { contactName: 'मीरा अय्यर' })).toBe(
      'Hi मीरा,',
    );
  });

  it('leaves text without variables, and unknown braces, untouched', () => {
    expect(fillSavedReply('Price is {{ask}} {not} {{', { agentName: 'R' })).toBe(
      'Price is {{ask}} {not} {{',
    );
  });
});
