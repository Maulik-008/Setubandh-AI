// The MVP 1 help articles (M1-35, plan §4.7). English only, like the legal text.
// An en.json key in double square brackets marks a label people see on screen: it is read from
// en.json at render time and shown in bold, so an article always uses the product's current
// wording (a missing key fails a test). Beta limits are the `beta` plan's (migration 0028); Settings shows a workspace's own.

import type { HelpSlug } from './slugs';

/** A paragraph, a bulleted list (`list`) or numbered steps (`steps`). */
export type HelpBlock = string | { list: string[] } | { steps: string[] };
export interface HelpSection {
  heading: string;
  blocks: HelpBlock[];
}
export interface HelpArticle {
  title: string;
  summary: string;
  sections: HelpSection[];
}

export const HELP_ARTICLES: Record<HelpSlug, HelpArticle> = {
  'connect-whatsapp': {
    title: 'Connect WhatsApp',
    summary:
      'Connect your WhatsApp Business number so customer messages arrive in the shared inbox.',
    sections: [
      {
        heading: 'Before you start',
        blocks: [
          {
            list: [
              'You need to be the Owner or an Admin of the workspace, and to have confirmed your email.',
              'Use a number that is not active in the regular WhatsApp or WhatsApp Business app. If Meta offers to keep the app on the same number, you can choose that instead.',
              'Have the phone with you: Meta sends a code by SMS or a phone call to check the number.',
              'Allow pop-ups for this site. Meta’s steps open in a Facebook window.',
              'During the beta a workspace can connect one WhatsApp number.',
            ],
          },
        ],
      },
      {
        heading: 'Connect your number',
        blocks: [
          {
            steps: [
              'Open Settings, then [[settings.tabs.channels]].',
              'Select [[settings.channels.connectWhatsApp]].',
              'In the Facebook window, sign in, choose your business (or create one) and your WhatsApp Business Account, then add your number and enter the code Meta sends.',
              'When the window closes, the number appears with the status [[settings.channels.status.connected]]. New customer messages now arrive in the inbox.',
            ],
          },
        ],
      },
      {
        heading: 'Add a payment method',
        blocks: [
          'Meta bills WhatsApp message fees to your WhatsApp Business Account, not to Setubandh AI. Add a payment method in WhatsApp Manager so templates can be sent. Settings, then Channels, links there.',
        ],
      },
      {
        heading: 'If something goes wrong',
        blocks: [
          {
            list: [
              'You closed the Facebook window early: nothing was changed. Select [[settings.channels.connectWhatsApp]] again.',
              'Nothing opens, or Facebook does not load: allow pop-ups, turn off ad blockers for this site, then reload the page.',
              'The channel shows [[settings.channels.status.needs_attention]]: it says what Meta reported and how to fix it. Usually you select [[settings.channels.reconnect]] and finish the steps again. Conversations are kept.',
            ],
          },
        ],
      },
    ],
  },
  'connect-facebook-instagram': {
    title: 'Connect Facebook and Instagram',
    summary:
      'Bring Messenger chats from your Facebook Page and Instagram direct messages into the shared inbox.',
    sections: [
      {
        heading: 'Before you start',
        blocks: [
          {
            list: [
              'You need to be the Owner or an Admin of the workspace.',
              'On Facebook you need full control of the Page, or its Messages task.',
              'Instagram must be a professional account (business or creator) linked to that Page. A personal Instagram account cannot be connected.',
              'During the beta a workspace can connect two Pages and two Instagram accounts.',
            ],
          },
        ],
      },
      {
        heading: 'Connect your Page and Instagram',
        blocks: [
          {
            steps: [
              'Open Settings, then [[settings.tabs.channels]].',
              'Select [[settings.channels.facebook.connect]].',
              'In the Facebook window, allow every Page and every permission it asks for.',
              'Back here, under [[settings.channels.facebook.pickTitle]], tick the Pages and Instagram accounts you want, then select [[settings.channels.facebook.connectChosen]].',
            ],
          },
          'Messenger chats, Instagram direct messages, story replies and story mentions then arrive in the inbox. Replies someone sends from Meta’s own inbox on Facebook or Instagram show in the conversation too, marked as sent outside Setubandh AI.',
        ],
      },
      {
        heading: 'My Instagram account is not listed',
        blocks: [
          {
            steps: [
              'In the Instagram app, open Settings, then Account type and tools, and switch to a professional account.',
              'On Facebook, open the Page’s settings, then Linked accounts, and connect that Instagram account.',
              'Come back to [[settings.tabs.channels]] and connect again.',
            ],
          },
        ],
      },
      {
        heading: 'Other problems',
        blocks: [
          {
            list: [
              'No Pages are found: connect again and allow every Page in the Facebook window, or ask the Page’s admin to give you full control.',
              'A Page shows [[settings.channels.facebook.state.connected_elsewhere]]: a Page or Instagram account can belong to one workspace at a time. Disconnect it there first.',
              'A channel shows [[settings.channels.status.needs_attention]]: follow the fix under it, usually [[settings.channels.reconnect]]. Conversations are kept.',
            ],
          },
        ],
      },
    ],
  },
  'invite-your-team': {
    title: 'Invite your team',
    summary: 'Add teammates so they can answer customers from the same inbox.',
    sections: [
      {
        heading: 'Roles',
        blocks: [
          {
            list: [
              '[[roles.owner]]: one per workspace. Everything an Admin can do, plus transferring ownership.',
              '[[roles.admin]]: manages members, channels and settings, and answers conversations.',
              '[[roles.agent]]: answers conversations.',
            ],
          },
          'The Owner and Admins can invite people.',
        ],
      },
      {
        heading: 'Send an invitation',
        blocks: [
          {
            steps: [
              'Open Settings, then [[settings.tabs.members]].',
              'Select [[settings.members.invite]].',
              'Enter your teammate’s email, choose a role and select [[settings.members.sendInvite]].',
              'They get an email with a link that works for 7 days. They create an account, or sign in, with that same email and join the workspace.',
            ],
          },
          'During the beta a workspace can have up to five members, and pending invitations count. [[settings.tabs.members]] shows how many places are left.',
        ],
      },
      {
        heading: 'The invitation did not arrive',
        blocks: [
          {
            list: [
              'Ask them to check their spam folder.',
              'Under [[settings.invitations.title]], select [[settings.invitations.resend]]. A new link resets the 7 days.',
              'An invitation works only for the email it was sent to. To use another address, select [[settings.invitations.revoke]] and invite that address.',
            ],
          },
        ],
      },
      {
        heading: 'Change a role or remove someone',
        blocks: [
          'In [[settings.tabs.members]], change the role next to their name, or select [[settings.members.remove]]. A removed member loses access on their next action; their past replies stay in the history. To hand the workspace to someone else, use [[settings.transfer.title]] on the same page.',
        ],
      },
    ],
  },
  '24-hour-window': {
    title: 'Why can’t I reply after 24 hours?',
    summary:
      'Meta lets businesses reply freely only for 24 hours after the customer’s last message. Here is what to do after that.',
    sections: [
      {
        heading: 'The 24-hour rule',
        blocks: [
          'WhatsApp, Messenger and Instagram allow a business to send any reply for 24 hours after the customer’s last message. Each new message from the customer starts the 24 hours again. This is Meta’s rule, and Setubandh AI follows it so your number and Pages stay in good standing.',
          'When the window is open, the conversation header shows the time left. It turns amber in the last two hours. In the inbox list, a conversation whose window has ended shows [[inbox.row.windowClosed]].',
        ],
      },
      {
        heading: 'On WhatsApp: send a template',
        blocks: [
          'After 24 hours you can still start the chat again with a template: a message Meta has approved in advance.',
          {
            steps: [
              'In the conversation, choose a template under [[inbox.templates.choose]].',
              'Fill in any values it asks for and check [[inbox.templates.preview]].',
              'Select [[inbox.templates.send]]. When the customer answers, the 24 hours start again and you can reply freely.',
            ],
          },
          'Templates are created in WhatsApp Manager. Once Meta approves one, it appears in Setubandh AI by itself. Meta may charge for templates.',
        ],
      },
      {
        heading: 'On Messenger and Instagram',
        blocks: [
          'Setubandh AI cannot restart these chats yet. Once the customer writes again, you can reply for another 24 hours.',
        ],
      },
      {
        heading: 'What still works',
        blocks: [
          {
            list: [
              'Internal notes, at any time: switch the composer to [[inbox.composer.note]].',
              'Assigning, resolving and reading the full history.',
            ],
          },
          'To avoid missing the window, turn on notifications in Settings, then [[settings.tabs.profile]], and assign new conversations quickly.',
        ],
      },
    ],
  },
};
