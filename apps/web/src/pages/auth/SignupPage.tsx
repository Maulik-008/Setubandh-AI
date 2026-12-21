import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { zodResolver } from '@hookform/resolvers/zod';
import { LEGAL_PAGES, signupRequestSchema, type SignupRequest } from '@setubandh/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { authApi } from '../../api/auth';
import { ApiError } from '../../api/client';
import { FormError } from '../../components/FormError';
import { TextField } from '../../components/TextField';
import { usePageTitle } from '../../components/usePageTitle';
import { CheckInbox } from './CheckInbox';

export function SignupPage() {
  const { t } = useTranslation();
  usePageTitle(t('auth.signup.title'));
  const [error, setError] = useState<unknown>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [params] = useSearchParams();
  const codeFromLink = params.get('code') ?? '';
  // Invite-only during the private pilot (M1-31). If the mode is unknown or changes under us, the
  // API's refusal shows the field too.
  const config = useQuery({ queryKey: ['signup-config'], queryFn: authApi.signupConfig });
  const [codeRequired, setCodeRequired] = useState(false);
  const askForCode = codeRequired || codeFromLink !== '' || config.data?.mode === 'invite_code';
  const form = useForm<SignupRequest>({
    resolver: zodResolver(signupRequestSchema),
    defaultValues: {
      name: '',
      email: '',
      password: '',
      workspaceName: '',
      inviteCode: codeFromLink,
      // Unchecked until the person ticks it; the schema only accepts `true` (M1-32).
      acceptedTerms: false as unknown as true,
    },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      // The browser time zone prefills the workspace's country, currency and time zone (M1-09).
      await authApi.signup({
        ...values,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      setSentTo(values.email);
    } catch (e) {
      if (e instanceof ApiError && e.fields.password)
        form.setError('password', { message: e.fields.password });
      else if (e instanceof ApiError && e.code === 'INVITE_CODE_REQUIRED') {
        setCodeRequired(true);
        form.setError('inviteCode', { message: e.message });
      } else setError(e);
    }
  });

  if (sentTo) return <CheckInbox email={sentTo} reason="verify" />;

  return (
    <>
      <Stack gap={2}>
        <Heading level={1}>{t('auth.signup.title')}</Heading>
        <Text color="secondary">{t('auth.signup.lead')}</Text>
      </Stack>
      <FormError error={error} />
      <form onSubmit={(e) => void onSubmit(e)} noValidate>
        <Stack gap={4}>
          <TextField
            control={form.control}
            name="name"
            label={t('fields.name')}
            autoComplete="name"
            hasAutoFocus
          />
          <TextField
            control={form.control}
            name="email"
            type="email"
            label={t('fields.workEmail')}
            autoComplete="email"
          />
          <TextField
            control={form.control}
            name="password"
            type="password"
            label={t('fields.password')}
            description={t('fields.passwordRules')}
            autoComplete="new-password"
          />
          <TextField
            control={form.control}
            name="workspaceName"
            label={t('fields.businessName')}
            autoComplete="organization"
          />
          {askForCode ? (
            <TextField
              control={form.control}
              name="inviteCode"
              label={t('fields.inviteCode')}
              description={t('auth.signup.inviteCodeHelp')}
              autoComplete="off"
              // When the refusal is what brings the field, take the person straight to it.
              hasAutoFocus={codeRequired}
            />
          ) : null}
          <Stack gap={2}>
            <Controller
              control={form.control}
              name="acceptedTerms"
              render={({ field, fieldState }) => (
                <CheckboxInput
                  label={t('auth.signup.acceptTerms')}
                  htmlName="acceptedTerms"
                  value={field.value === true}
                  onChange={(checked) => field.onChange(checked)}
                  // Said under the label, not as a detached "· Required" column (redesign).
                  description={t('auth.signup.acceptRequired')}
                  status={
                    fieldState.error?.message
                      ? { type: 'error', message: fieldState.error.message }
                      : undefined
                  }
                />
              )}
            />
            <Text size="sm" color="secondary">
              {t('auth.signup.readTerms')}{' '}
              {LEGAL_PAGES.map((legal, i) => (
                <span key={legal.slug}>
                  {i === 0 ? null : i === LEGAL_PAGES.length - 1 ? ' and ' : ', '}
                  <Link href={legal.path} target="_blank" rel="noopener">
                    {legal.title}
                  </Link>
                </span>
              ))}
              {t('auth.signup.readTermsEnd')}
            </Text>
          </Stack>
          <Button
            type="submit"
            variant="primary"
            width="100%"
            label={t('auth.signup.submit')}
            isLoading={form.formState.isSubmitting}
          />
        </Stack>
      </form>
      <Text color="secondary">
        {t('auth.signup.haveAccount')} <Link href="/login">{t('auth.signup.signIn')}</Link>
      </Text>
    </>
  );
}
