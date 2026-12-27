import { DOCS_SITE, MAUSBOT_SITE } from "@contobot/i18n/docs";
import { Button, Logo, ProviderLogo } from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { LanguageSelect } from "@/components/LanguageSelect";
import { useMarketplaceWords } from "@/components/marketplace/words";
import "./site-frame.css";

/** ContoBot's repository: the code, the issues and the pull requests. */
const GITHUB_URL = "https://github.com/vitoria-iris/ContoBot";
/** Where people who run ContoBot on their own server, and developers, write to the team. */
const SUPPORT_EMAIL = "contato@contobot.com.br";

/** The floating glass bar: the logo, the language, the code on GitHub and sign in. */
export function SiteBar({
  signIn = true,
  marketplace: showMarketplace = false,
}: {
  /** Someone signed in sees no "Entrar". */
  signIn?: boolean;
  /** The Marketplace's grid, for someone signed in (docs/adr/doug-0114, addendum 2026-12-11). */
  marketplace?: boolean;
}) {
  const { t } = useTranslation();
  const marketplace = useMarketplaceWords();
  return (
    <header className="cl-bar">
      <div className="cl-bar__in cl-glass">
        <Link to="/" className="cl-bar__logo" aria-label={t("companies.landing.home")}>
          <Logo size={24} />
        </Link>
        <span className="cl-bar__end">
          <span className="cl-bar__lang">
            <LanguageSelect signedIn={false} align="end" />
          </span>
          {showMarketplace && (
            <Button asChild size="sm" variant="ghost" className="cl-bar__market">
              <Link to="/marketplace">{marketplace.explore.open}</Link>
            </Button>
          )}
          <Button asChild size="sm" variant="ghost" className="cl-bar__gh">
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" aria-label={t("companies.landing.github")}>
              <ProviderLogo id="github" size="xs" />
              <span className="cl-bar__gh-name">GitHub</span>
            </a>
          </Button>
          {signIn && (
            <Button asChild size="sm" variant="ghost" className="cl-bar__signin">
              <Link to="/login">{t("companies.landing.nav.signIn")}</Link>
            </Button>
          )}
        </span>
      </div>
    </header>
  );
}

/** The foot under a public page of the site (a shared bot's link, the public Marketplace). */
export function SiteFoot({ marketplace: showMarketplace = false }: { marketplace?: boolean }) {
  const { t, i18n } = useTranslation();
  const marketplace = useMarketplaceWords();
  const inPt = i18n.language?.toLowerCase().startsWith("pt");
  return (
    <footer className="cl-foot">
      <span className="cl-foot__brand">
        <Logo size={20} />
        <span>{t("companies.landing.foot.line")}</span>
      </span>
      <span className="cl-foot__links">
        <span className="cl-foot__lang">
          <LanguageSelect signedIn={false} align="end" />
        </span>
        <a className="ac-link" href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
          GitHub
        </a>
        {showMarketplace && (
          <Link className="ac-link" to="/marketplace">
            {marketplace.explore.open}
          </Link>
        )}
        <Link className="ac-link" to="/docs">
          {t("companies.landing.foot.docs")}
        </Link>
        <Link className="ac-link" to="/download">
          {t("companies.landing.foot.download")}
        </Link>
        <a className="ac-link" href={`mailto:${SUPPORT_EMAIL}`}>
          {t("companies.landing.foot.support")}
        </a>
        <Link className="ac-link" to={inPt ? "/termos" : "/terms"}>
          {t("companies.page.terms")}
        </Link>
        <Link className="ac-link" to={inPt ? "/privacidade" : "/privacy"}>
          {t("companies.page.privacy")}
        </Link>
        <Link className="ac-link cl-foot__signin" to="/login">
          {t("companies.landing.nav.signIn")}
        </Link>
      </span>
      <p className="cl-foot__credits">
        {t("companies.landing.foot.credits")}{" "}
        <a className="ac-link" href={DOCS_SITE} target="_blank" rel="noopener noreferrer">
          agentes.chat
        </a>
        {" · "}
        <a className="ac-link" href={MAUSBOT_SITE} target="_blank" rel="noopener noreferrer">
          MausBot
        </a>
      </p>
    </footer>
  );
}
