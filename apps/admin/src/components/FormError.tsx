import { Banner } from '@astryxdesign/core/Banner';
import { errorMessage } from '../api/client';

/** The API's plain-language message for a failed submit, announced to screen readers. */
export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div role="alert" data-form-error>
      <Banner status="error" title={errorMessage(error)} />
    </div>
  );
}
