/**
 * The login screen, and signing in again when a sign-in runs out mid-edit.
 * A login that works by redirect needs no Studio code: `system.info` lists a
 * label and a start route for each, and the Studio draws a button (spec
 * section 08).
 */
import { ButtonLink } from '@vandracms/ui'
import { useEffect, useRef, useState } from 'react'
import { LOGIN_WINDOW, SIGNED_IN_MESSAGE, type SignInWatch } from '../auth.js'
import { useT } from '../strings/index.js'
import { useStudio } from './context.js'

type Login = { label: string; start: string }

/** The Studio's own address without the route, which is where a login comes back to. */
const studioHome = () => `${window.location.origin}${window.location.pathname}${window.location.search}`

/**
 * The first screen anyone sees on a hosted Studio: a card in the middle of
 * the window with the brand, a heading and one button per login. The first
 * login is the primary button.
 */
export function LoginScreen({
  title,
  logins,
  signIn,
  logo,
}: {
  title: string
  logins: Login[]
  signIn: SignInWatch
  /** The theme's brand logo, an image address. The title's first letter stands in without one. */
  logo?: string
}) {
  const t = useT()
  // Nothing is open yet, so the login takes the whole window and comes back to the same route.
  return (
    <main className="vs-main vs-login" data-testid="login">
      <section className="vs-login-card" aria-labelledby="vs-login-title">
        {logo ? (
          <img className="vs-login-logo" src={logo} alt="" />
        ) : (
          <span className="vs-login-mark" aria-hidden="true">
            {title.trim().charAt(0).toUpperCase() || 'V'}
          </span>
        )}
        <h1 id="vs-login-title">{t('login.title', { title })}</h1>
        <p className="vs-login-note">{t('login.intro', { count: logins.length })}</p>
        <div className="vs-login-actions">
          {logins.map((login, index) => (
            <ButtonLink
              key={login.start}
              variant={index === 0 ? 'primary' : 'default'}
              href={signIn.loginHref(login.start, window.location.href)}
            >
              {login.label}
            </ButtonLink>
          ))}
        </div>
      </section>
    </main>
  )
}

/**
 * Shown when a call was refused because the sign-in ran out. The login opens
 * in a window of its own, so the page with the unsaved work stays as it is.
 * When that window reports back, closes or gives focus back, the Studio asks
 * who is signed in, and the editors send what they kept.
 */
export function SignInAgain() {
  const { signIn, logins } = useStudio()
  const t = useT()
  const [blocked, setBlocked] = useState<string>()
  const [still, setStill] = useState(false)
  const popup = useRef<Window | null>(null)

  useEffect(() => {
    const look = async (report: boolean) => {
      const ok = await signIn.check()
      if (report) setStill(!ok)
    }
    const onMessage = (event: MessageEvent) => {
      if (event.origin === window.location.origin && event.data?.type === SIGNED_IN_MESSAGE) void look(true)
    }
    const onFocus = () => void look(false)
    // A login window that closes without a message, such as one that ended on the provider's page.
    const timer = setInterval(() => {
      if (popup.current?.closed) {
        popup.current = null
        void look(true)
      }
    }, 500)
    window.addEventListener('message', onMessage)
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(timer)
      window.removeEventListener('message', onMessage)
      window.removeEventListener('focus', onFocus)
    }
  }, [signIn])

  const open = (login: Login) => {
    const href = signIn.loginHref(login.start, studioHome())
    setStill(false)
    popup.current = window.open(href, LOGIN_WINDOW, 'popup,width=520,height=680')
    // Pop-ups refused: offer the same login as a link to a new tab.
    setBlocked(popup.current ? undefined : href)
  }

  return (
    <div className="vs-banner vs-banner-danger vs-signin-again" role="alert" data-testid="signed-out">
      <p>
        <strong>{t('login.expired')}</strong> {t('login.expired.kept')}
      </p>
      {logins.map((login) => (
        <button
          key={login.start}
          type="button"
          className="vs-button vs-button-primary"
          onClick={() => open(login)}
        >
          {login.label}
        </button>
      ))}
      <button
        type="button"
        className="vs-button"
        onClick={() => void signIn.check().then((ok) => setStill(!ok))}
      >
        {t('login.done')}
      </button>
      {blocked ? (
        <p>
          {t.rich('login.blocked', {
            link: (
              <a href={blocked} target={LOGIN_WINDOW} rel="opener">
                {t('login.blocked.link')}
              </a>
            ),
          })}
        </p>
      ) : null}
      {still ? <p className="vs-muted">{t('login.notYet')}</p> : null}
    </div>
  )
}
