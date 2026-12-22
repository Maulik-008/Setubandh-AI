import type { LegalPageSlug } from '@setubandh/shared';

// The legal text (M1-32, plan §4.7). English only: a translation is a separate legal document.
// {entity}, {email} and {grievance} come from the server's LEGAL_* settings at render time.
// Have the text reviewed by a lawyer before launch, and bump LEGAL_VERSION when it changes.

/** A paragraph, or a list when it is an array. */
export type LegalBlock = string | string[];
export interface LegalSection {
  heading: string;
  blocks: LegalBlock[];
}
export interface LegalDocument {
  lead: string;
  sections: LegalSection[];
}

export const LEGAL_CONTENT: Record<LegalPageSlug, LegalDocument> = {
  terms: {
    lead: 'These terms are the agreement between your business and {entity} for using Setubandh AI. Please read them before you create an account.',
    sections: [
      {
        heading: 'The service',
        blocks: [
          'Setubandh AI is a shared inbox for WhatsApp, Instagram and Facebook Messenger. You connect your own business accounts and your team answers customers from one place.',
          'During the beta the service is free, its limits are shown in Settings, and features may change. We will tell workspace owners by email before a change that removes something they use.',
        ],
      },
      {
        heading: 'Your account and workspace',
        blocks: [
          [
            'You must be at least 18 and able to act for the business you sign up for.',
            'Keep your password and any two-step codes private. You are responsible for what happens in your account.',
            'The workspace owner decides who joins the workspace and what they may do.',
          ],
        ],
      },
      {
        heading: 'Your content and your customers',
        blocks: [
          'The messages, contacts and files in your workspace belong to your business. You give us permission to store and process them only to run the service for you.',
          'Your business is responsible for its customers: for having their consent to be contacted, for what is said to them, and for answering their requests about their data. Our Acceptable Use Policy applies to everything sent through the service.',
        ],
      },
      {
        heading: 'Meta platforms',
        blocks: [
          'WhatsApp, Instagram and Messenger are provided by Meta. Your use of them through Setubandh AI must also follow Meta’s terms and policies, including the WhatsApp Business Policy. Meta may charge your WhatsApp Business Account for messages; those charges are between you and Meta.',
        ],
      },
      {
        heading: 'Availability and changes',
        blocks: [
          'We work to keep the service available and your data safe, but during the beta we cannot promise that it will always be available or free of errors. We may suspend a workspace that breaks these terms or the Acceptable Use Policy, and will say why.',
        ],
      },
      {
        heading: 'Ending the service',
        blocks: [
          'You can stop using the service at any time. The workspace owner can ask for an export of the workspace data, or for its deletion, by writing to {email}. We may end the beta with 30 days’ notice by email, and will offer an export first.',
        ],
      },
      {
        heading: 'Liability',
        blocks: [
          'To the extent the law allows, the service is provided as it is during the beta, and {entity} is not liable for indirect or consequential losses, or for losses caused by Meta’s platforms or by how you use the service.',
        ],
      },
      {
        heading: 'Law and contact',
        blocks: [
          'These terms are governed by the laws of India. Questions about these terms: {email}.',
        ],
      },
    ],
  },
  privacy: {
    lead: 'This policy explains what personal data Setubandh AI handles, why, and the choices you have. {entity} runs the service.',
    sections: [
      {
        heading: 'Who is responsible',
        blocks: [
          'For your account and workspace details, {entity} decides how the data is used. For the messages and contacts of your customers, your business decides, and {entity} processes that data on your behalf to run the service.',
        ],
      },
      {
        heading: 'What we collect',
        blocks: [
          [
            'Account details: your name, email address, password (stored only as a secure hash), two-step sign-in settings and the workspaces you belong to.',
            'Workspace content: the conversations, contacts, notes, files and channel connections your team creates or receives.',
            'Usage and security records: sign-ins, devices, IP addresses, audit logs of changes, and error reports, kept to protect accounts and fix problems.',
            'Data from Meta when you connect a channel: page, account and phone number details, and the messages and profile names Meta sends for your customers.',
          ],
        ],
      },
      {
        heading: 'Why we use it',
        blocks: [
          'To provide the inbox and its notifications, to keep accounts and workspaces secure, to answer support requests, to meet legal obligations and to improve the service. We do not sell personal data and we do not use your customers’ messages for advertising.',
        ],
      },
      {
        heading: 'Who we share it with',
        blocks: [
          'Only the service providers we need to run the service, under contracts that limit their use of the data: hosting and file storage, email delivery, error tracking, and Meta when we send and receive messages on your behalf. We share data with authorities only when the law requires it.',
        ],
      },
      {
        heading: 'Where it is stored and for how long',
        blocks: [
          [
            'Messages and their media are kept for the message history of your plan (12 months during the beta) and then deleted automatically.',
            'Account and workspace details are kept while the account or workspace exists.',
            'Audit logs are kept for 2 years.',
            'When a workspace is deleted, its conversations, contacts, files and settings are deleted.',
          ],
        ],
      },
      {
        heading: 'Your rights',
        blocks: [
          'You can see and correct your profile in Settings. You can ask for a copy of your data, for its correction or deletion, or withdraw consent, by writing to {email}. If you are a customer of a business that uses Setubandh AI, please contact that business first; we will help them answer you.',
          'To have the data received through a Facebook or Instagram connection deleted, follow the steps on our data deletion page.',
        ],
      },
      {
        heading: 'Security',
        blocks: [
          'Connections are encrypted, access tokens for Meta are encrypted at rest, each workspace’s data is kept separate from every other workspace, and staff access is limited and logged.',
        ],
      },
      {
        heading: 'Grievance officer and contact',
        blocks: [
          'Under India’s Digital Personal Data Protection Act, you can raise a grievance with our grievance officer: {grievance}. For any other privacy question, write to {email}.',
        ],
      },
    ],
  },
  'acceptable-use': {
    lead: 'This policy lists what you may not do with Setubandh AI. It protects your customers, other businesses and the channels we all rely on.',
    sections: [
      {
        heading: 'Messaging people who agreed',
        blocks: [
          'Only message people who have chosen to hear from your business. On WhatsApp, you must collect a customer’s opt-in before you message them first, keep a record of it, and stop when they ask you to. Follow the WhatsApp Business Policy and Meta’s Commerce Policies.',
        ],
      },
      {
        heading: 'Not allowed',
        blocks: [
          [
            'Spam, bulk messages to bought or scraped lists, or messages people did not ask for.',
            'Content that is illegal, fraudulent, deceptive, hateful, harassing or sexually explicit, or that exploits children.',
            'Selling or promoting goods and services that Meta’s policies or Indian law forbid.',
            'Pretending to be another person or business, or hiding who is sending a message.',
            'Collecting passwords, payment card numbers or government ID numbers in chat.',
            'Trying to get into other workspaces or accounts, test our security without permission, or overload the service.',
          ],
        ],
      },
      {
        heading: 'Your team',
        blocks: [
          'The workspace owner is responsible for how every member uses the workspace, and should remove access when someone leaves.',
        ],
      },
      {
        heading: 'If this policy is broken',
        blocks: [
          'We may remove content, suspend a workspace or end an account, and Meta may restrict your channels. Report misuse to {email}.',
        ],
      },
    ],
  },
};

/** The data deletion instructions (M1-32; requirements §5.5): the URL given to Meta. */
export const DATA_DELETION_CONTENT: LegalDocument = {
  lead: 'If you messaged a business on Facebook Messenger or Instagram and that business uses Setubandh AI, you can have the data we received about you deleted.',
  sections: [
    {
      heading: 'Remove the connection in Facebook',
      blocks: [
        [
          'Open Facebook and go to Settings and privacy, then Settings.',
          'Choose Apps and websites, find Setubandh AI and select Remove.',
          'Select Send request under data deletion. Facebook gives you a confirmation code and a link back to this page, where you can check the status.',
        ],
      ],
    },
    {
      heading: 'What we delete',
      blocks: [
        'In every workspace where your Messenger or Instagram account appears, we delete your contact, your conversations, the messages and media in them, and the team’s notes about them. Stored copies of the messages Meta sent us are cleared too. This normally finishes within a day.',
        'Meta gives each app its own ID for you. If you used Facebook only to sign in to Setubandh AI, we never stored that ID, so there is nothing to delete and the request completes straight away.',
      ],
    },
    {
      heading: 'WhatsApp and other requests',
      blocks: [
        'WhatsApp conversations are held by the business you wrote to, under your phone number. Ask that business to delete them, or write to {email} and we will help them answer you.',
        'For any other question about your data, write to {email}. Our grievance officer is {grievance}.',
      ],
    },
  ],
};
