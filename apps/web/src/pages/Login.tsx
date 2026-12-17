import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, ErrorNote, Field } from '../components/ui';
import { useSession } from '../lib/session';
import { t } from '../lib/i18n';

export function LoginPage() {
  const { login, register, verifyEmail, refreshTenants } = useSession();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'signin' | 'create'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [verificationToken, setVerificationToken] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signin') {
        await login(email, password);
        navigate('/');
      } else {
        const result = await register({
          email,
          password,
          displayName: displayName || email.split('@')[0]!,
          ...(organizationName ? { organizationName } : {}),
        });
        setVerificationToken(result.verificationToken ?? null);
        await refreshTenants();
      }
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  if (verificationToken) {
    return (
      <div className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-4 px-4 py-10">
        <Card className="space-y-4">
          <h1 className="text-lg font-semibold">{t('auth.verifyEmail')}</h1>
          <p className="text-sm text-muted">
            In this demo the verification token is returned in the response instead of being emailed. Confirm it to
            finish setting up the account.
          </p>
          <code className="block break-all rounded-lg bg-surface-2 p-3 text-xs">{verificationToken}</code>
          <Button
            className="w-full"
            onClick={async () => {
              setBusy(true);
              try {
                await verifyEmail(verificationToken);
                setVerificationToken(null);
                navigate('/');
              } catch (caught) {
                setError(caught);
              } finally {
                setBusy(false);
              }
            }}
            disabled={busy}
          >
            Confirm email and continue
          </Button>
          <ErrorNote error={error} />
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-4 px-4 py-10">
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight">{t('app.name')}</h1>
        <p className="mt-1 text-sm text-muted">{t('app.tagline')}</p>
      </div>
      <Card className="space-y-4">
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-surface-2 p-1">
          {(['signin', 'create'] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setMode(option)}
              className={`min-h-10 rounded-lg text-sm font-medium ${mode === option ? 'bg-surface shadow-sm' : 'text-muted'}`}
            >
              {option === 'signin' ? t('auth.signIn') : t('auth.createAccount')}
            </button>
          ))}
        </div>
        <form className="space-y-3" onSubmit={submit}>
          <Field label={t('common.email')} name="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
          <Field
            label={t('common.password')}
            name="password"
            type="password"
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            hint={mode === 'create' ? 'At least 12 characters, with upper case, lower case and a digit.' : undefined}
          />
          {mode === 'create' ? (
            <>
              <Field label={t('auth.yourName')} name="displayName" value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
              <Field
                label={t('auth.workspaceName')}
                name="organizationName"
                value={organizationName}
                onChange={(event) => setOrganizationName(event.target.value)}
                hint={t('auth.workspaceHint')}
              />
            </>
          ) : null}
          <ErrorNote error={error} />
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? t('common.working') : mode === 'signin' ? t('auth.signIn') : t('auth.createAccount')}
          </Button>
        </form>
      </Card>
      <p className="text-center text-xs text-muted">
        {t('auth.demoAccounts')}
      </p>
    </div>
  );
}
