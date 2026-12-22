import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  adminLoginRequestSchema,
  type AdminLoginRequest,
  type AdminSessionResponse,
} from '@setubandh/shared';
import { ColorModeToggle } from '@setubandh/ui';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate, useSearchParams } from 'react-router';
import { api, ApiError } from '../api/client';
import { useAdminSession } from '../auth/AdminSession';
import { safeNext } from '../auth/guards';
import { FormError } from '../components/FormError';
import { TextField } from '../components/TextField';
import { usePageTitle } from '../components/usePageTitle';
import { AdminMark } from '../shell/AdminMark';

/** Admin sign-in (M1-30): email, password and the 6-digit code, always, in one step. */
export function LoginPage() {
  usePageTitle('Sign in');
  const { signIn } = useAdminSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [error, setError] = useState<unknown>(null);
  const form = useForm<AdminLoginRequest>({
    resolver: zodResolver(adminLoginRequestSchema),
    defaultValues: { email: '', password: '', code: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const result = await api<AdminSessionResponse>('/admin/auth/login', {
        method: 'POST',
        body: values,
      });
      signIn(result);
      await navigate(safeNext(params.get('next')), { replace: true });
    } catch (e) {
      // A used or wrong code fails like a wrong password; clear it so the next one is fresh.
      form.setValue('code', '');
      if (e instanceof ApiError && e.code === 'TOO_MANY_ATTEMPTS') {
        const minutes = Math.ceil(Number(e.details?.retryAfterSeconds ?? 900) / 60);
        setError(
          new ApiError(e.code, `Too many attempts. Try again in ${minutes} minutes.`, e.status),
        );
      } else setError(e);
    }
  });

  return (
    <main className="flex min-h-dvh flex-col items-center bg-tint-violet/50 px-4 py-6 sm:px-6">
      <header className="flex w-full max-w-5xl items-center justify-between">
        <span className="inline-flex rounded-full bg-card px-4 py-2">
          <AdminMark />
        </span>
        <ColorModeToggle isCompact />
      </header>
      <section className="flex w-full flex-1 items-center justify-center py-10">
        <Card width="100%" maxWidth={440} padding={8}>
          <Stack gap={6}>
            <Stack gap={2}>
              <Heading level={1}>Admin sign-in</Heading>
              <Text color="secondary">
                Platform staff only. Every sign-in needs the code from your authenticator app.
              </Text>
            </Stack>
            <Banner status="info" title="Actions here are recorded in the platform audit log." />
            <FormError error={error} />
            <form onSubmit={(e) => void onSubmit(e)} noValidate>
              <Stack gap={4}>
                <TextField
                  control={form.control}
                  name="email"
                  type="email"
                  label="Email"
                  autoComplete="username"
                  hasAutoFocus
                />
                <TextField
                  control={form.control}
                  name="password"
                  type="password"
                  label="Password"
                  autoComplete="current-password"
                />
                <TextField
                  control={form.control}
                  name="code"
                  label="6-digit code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                />
                <Button
                  type="submit"
                  variant="primary"
                  width="100%"
                  label="Sign in"
                  isLoading={form.formState.isSubmitting}
                />
              </Stack>
            </form>
          </Stack>
        </Card>
      </section>
    </main>
  );
}
