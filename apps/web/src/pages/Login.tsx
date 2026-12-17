import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, ErrorNote, Field } from '../components/ui';
import { useSession } from '../lib/session';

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
          <h1 className="text-lg font-semibold">Verify your email</h1>
          <p className="text-sm text-slate-600">
            In this demo the verification token is returned in the response instead of being emailed. Confirm it to
            finish setting up the account.
          </p>
          <code className="block break-all rounded-lg bg-slate-100 p-3 text-xs">{verificationToken}</code>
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
        <h1 className="text-2xl font-semibold tracking-tight">OrderFlow</h1>
        <p className="mt-1 text-sm text-slate-600">Orders, stock and payments for your shop.</p>
      </div>
      <Card className="space-y-4">
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1">
          {(['signin', 'create'] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setMode(option)}
              className={`min-h-10 rounded-lg text-sm font-medium ${mode === option ? 'bg-white shadow-sm' : 'text-slate-600'}`}
            >
              {option === 'signin' ? 'Sign in' : 'Create account'}
            </button>
          ))}
        </div>
        <form className="space-y-3" onSubmit={submit}>
          <Field label="Email" name="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
          <Field
            label="Password"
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
              <Field label="Your name" name="displayName" value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
              <Field
                label="Workspace name"
                name="organizationName"
                value={organizationName}
                onChange={(event) => setOrganizationName(event.target.value)}
                hint="Optional. You can create one later."
              />
            </>
          ) : null}
          <ErrorNote error={error} />
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? 'Working...' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </Button>
        </form>
      </Card>
      <p className="text-center text-xs text-slate-500">
        Demo accounts after seeding: owner@northwind.demo or owner@kite.demo, password Str0ngPassword!23
      </p>
    </div>
  );
}
