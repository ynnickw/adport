import { FaAmazon, FaLinkedin } from 'react-icons/fa';
import { SiEbay, SiMatomo, SiPosthog, SiPlausibleanalytics, SiGoogleanalytics, SiGooglesearchconsole, SiGoogletagmanager, SiPinterest, SiSpotify, SiUnity, SiX } from 'react-icons/si';
import { RiOpenaiFill } from 'react-icons/ri';
import { SnapchatLogo } from './snapchat-logo';

export function BrandMark() {
  return <span className="brand-mark" aria-hidden="true" />;
}

/** Adport wordmark with the signature orange dot. */
export function BrandLockup({ size = 'default' }: { size?: 'default' | 'large' }) {
  return (
    <span className={`brand-lockup${size === 'large' ? ' brand-lockup-large' : ''}`}>
      <span className="domain-wordmark">adport<span className="wordmark-dot">.</span></span>
    </span>
  );
}

export { providerLabel } from '@/lib/cloud/providers';

export function ProviderLogo({ name }: { name: string }) {
  switch (name) {
    case 'gravity':
      return <svg viewBox="0 0 375 375" fill="currentColor" aria-hidden="true"><g transform="scale(2.388535)"><path fillRule="evenodd" clipRule="evenodd" d="M100.731 3.27415C80.8003 -2.71024 58.5524 -0.784462 39.1075 10.4421C19.6204 21.6929 6.81088 40.0638 2.07292 60.3466C4.29737 52.1778 22.1954 36.7108 46.2541 22.8204C70.2067 8.99138 92.4638 1.21865 100.731 3.27415Z"/><path fillRule="evenodd" clipRule="evenodd" d="M145.894 39.0384C138.466 26.1729 102.125 33.2483 64.7373 54.8342L64.749 54.8544C27.3392 76.4529 3.07499 104.4 10.4893 117.241C0.546464 100.02 -2.10672 80.6038 1.59446 62.5311C1.79184 62.8846 2.02276 63.2885 2.28846 63.7487C6.00144 70.1798 31.7103 62.2775 59.7036 46.1155C87.6969 29.9536 107.395 11.6402 103.682 5.20916C103.279 4.51127 102.6 3.97033 101.701 3.58828C119.684 9.22908 135.718 21.4124 145.894 39.0384Z"/><path fillRule="evenodd" clipRule="evenodd" d="M55.5301 152.937C75.4772 158.997 97.8108 157.076 117.278 145.837C136.701 134.623 149.514 116.306 154.285 96.0332C151.919 104.198 134.072 119.609 110.119 133.438C86.1668 147.267 63.6948 155.108 55.5301 152.937Z"/><path fillRule="evenodd" clipRule="evenodd" d="M145.894 39.0384C153.321 51.9022 129.044 79.8269 91.6362 101.424C54.2483 123.01 17.9062 130.084 10.4793 117.22C20.6673 134.866 36.6766 147.008 54.6725 152.67C53.7739 152.286 53.0962 151.746 52.6933 151.048C48.992 144.638 68.6783 126.304 96.6716 110.142C124.685 93.9685 150.385 86.0981 154.087 92.5089C154.49 93.2068 154.618 94.0634 154.502 95.034C158.606 76.5848 156.073 56.6608 145.898 39.0364L145.894 39.0384Z"/></g></svg>;
    case 'amazon':
      return <FaAmazon className="amazon-logo" color="#232f3e" aria-hidden="true" />;
    case 'ebay':
      return <SiEbay color="#e53238" aria-hidden="true" />;
    case 'openai':
      return <RiOpenaiFill color="#111" aria-hidden="true" />;
    case 'unity':
      return <SiUnity color="#000" aria-hidden="true" />;
    case 'matomo':
      return <SiMatomo color="#3152a0" aria-hidden="true" />;
    case 'posthog':
      return <SiPosthog color="#000000" aria-hidden="true" />;
    case 'plausible':
      return <SiPlausibleanalytics color="#5850ec" aria-hidden="true" />;
    case 'ga4':
      return <SiGoogleanalytics color="#e37400" aria-hidden="true" />;
    case 'gsc':
      return <SiGooglesearchconsole color="#4285f4" aria-hidden="true" />;
    case 'gtm':
      return <SiGoogletagmanager color="#4285f4" aria-hidden="true" />;
    case 'snapchat':
      return <SnapchatLogo />;
    case 'spotify':
      return <SiSpotify className="spotify-logo" color="#1ed760" aria-hidden="true" />;
    case 'pinterest':
      return <SiPinterest className="pinterest-logo" color="#e60023" aria-hidden="true" />;
    case 'linkedin':
      return <FaLinkedin className="linkedin-logo" color="#0a66c2" aria-hidden="true" />;
    case 'x':
      return <SiX className="x-logo" color="#000" aria-hidden="true" />;
    case 'google':
      return (
        <svg className="google-logo" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 22.93a4 4 0 1 1 0-8 4 4 0 0 1 0 8Z" />
          <path d="M23.464 16.929 15.463 3.072A4 4 0 0 0 8.534 7.072l8.001 13.857a4 4 0 0 0 6.929-4Z" />
          <path d="M7.514 4.844 1.565 15.148A4.5 4.5 0 0 1 4 14.43a4.5 4.5 0 0 1 4.494 4.715l3.217-5.573-3.61-6.25a4 4 0 0 1-.587-2.478Z" />
        </svg>
      );
    case 'meta':
      return (
        <svg className="meta-logo" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6.915 4.03C2.484 4.03 0 9.95 0 14.449c0 3.37 1.276 5.521 4.439 5.521 2.93 0 4.146-2.574 6.628-6.764l.942-1.664 2.335 3.895c1.883 3.15 3.38 4.533 5.53 4.533 2.788 0 4.126-1.93 4.126-5.56 0-5.53-2.73-10.38-6.8-10.38-2.04 0-3.835 1.53-5.173 3.348C10.16 5.01 8.593 4.03 6.915 4.03Zm-.04 2.606c1.55 0 2.445 1.193 3.908 3.025l-1.02 1.566c-2.22 3.41-3.576 6.155-5.323 6.155-1.23 0-2.154-1.075-2.154-2.9 0-3.755 2.088-7.846 4.588-7.846Zm10.2-.553c2.488 0 4.639 4.054 4.639 8.4 0 1.547-.368 2.899-1.839 2.899-1.193 0-2.027-1.42-4.496-5.362l-1.872-3.008c1.12-1.814 2.248-2.929 3.559-2.929Z" />
        </svg>
      );
    case 'tiktok':
      return (
        <svg className="tiktok-logo" viewBox="0 0 58 58" aria-hidden="true">
          <path d="M25.98 0v37.68c0 4.94-3.55 8.11-7.88 8.11-1.43 0-2.79-.33-3.97-.95 1.5 1.91 3.87 3.01 6.47 3.01 4.32 0 7.87-3.17 7.87-8.11V2.06h6.85A20.3 20.3 0 0 1 34.87 0h-8.89ZM20.36 21.91v-1.87a15.6 15.6 0 0 0-2.45-.19C8.16 19.85 0 27.66 0 37.35c0 6.36 3.1 11.79 7.81 15.01a18.09 18.09 0 0 1-5.32-12.96c0-9.67 8.14-17.48 17.87-17.49Zm29-6.56v-1.69a17.4 17.4 0 0 1-7.63-2.55 16.14 16.14 0 0 0 7.63 4.24Z" fill="#2DCCD3" />
          <path d="M41.73 11.11a17.48 17.48 0 0 1-4.37-9.05h-2.04c1.16 4.23 3.56 7.18 6.41 9.05Zm7.63 11.37a19.31 19.31 0 0 1-11-2.97c3.84 3.84 8.5 5.03 13.5 5.03v-8.82a17.4 17.4 0 0 1-2.5-.37v7.13ZM14.13 44.84a8.05 8.05 0 0 1-1.7-5.1c0-5.7 4.47-8.72 10.42-8.09v-9.55a14.98 14.98 0 0 0-2.45-.2h-.04v7.69c-5.95-.62-10.42 2.38-10.42 8.09 0 3.34 1.71 5.87 4.19 7.16Zm21.74-7.78c0 12.03-9.22 18.41-17.91 18.41-3.76 0-7.26-1.14-10.15-3.11a18.12 18.12 0 0 0 12.64 5.17c8.69 0 17.91-6.38 17.91-18.41V19.51a19.9 19.9 0 0 1-2.49-2.06v19.61Z" fill="#F1204A" />
          <path d="M35.32 2.06h-6.85v37.68c0 4.94-3.55 8.11-7.87 8.11-2.6 0-4.97-1.1-6.47-3.01-2.48-1.29-4.19-3.82-4.19-7.16 0-5.71 4.47-8.71 10.42-8.09v-7.68C10.63 21.93 2.49 29.73 2.49 39.4c0 5.16 2.04 9.71 5.32 12.96 2.89 1.97 6.39 3.11 10.15 3.11 8.69 0 17.91-6.38 17.91-18.41V17.45c.8.8 1.63 1.48 2.49 2.06a19.31 19.31 0 0 0 11 2.97v-7.13a16.14 16.14 0 0 1-7.63-4.24c-2.85-1.87-5.25-4.82-6.41-9.05Z" fill="#000" />
        </svg>
      );
    case 'apple':
      return (
        <svg className="apple-logo" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09Zm3.377-3.065C16.372 2.819 16.929 1.403 16.774 0c-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.56-1.701Z" />
        </svg>
      );
    case 'microsoft':
      return (
        <svg className="microsoft-logo" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M0 0h11.4v11.4H0Z" />
          <path d="M12.6 0H24v11.4H12.6Z" />
          <path d="M0 12.6h11.4V24H0Z" />
          <path d="M12.6 12.6H24V24H12.6Z" />
        </svg>
      );
    case 'reddit':
      return (
        <svg className="reddit-logo" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0zm5.01 4.744c.688 0 1.25.561 1.25 1.249a1.25 1.25 0 0 1-2.498.056l-2.597-.547-.8 3.747c1.824.07 3.48.632 4.674 1.488.308-.309.73-.491 1.207-.491.968 0 1.754.786 1.754 1.754 0 .716-.435 1.333-1.01 1.614a3.111 3.111 0 0 1 .042.52c0 2.694-3.13 4.87-7.004 4.87-3.874 0-7.004-2.176-7.004-4.87 0-.183.015-.366.043-.534A1.748 1.748 0 0 1 4.028 12c0-.968.786-1.754 1.754-1.754.463 0 .898.196 1.207.49 1.207-.883 2.878-1.43 4.744-1.487l.885-4.182a.342.342 0 0 1 .14-.197.35.35 0 0 1 .238-.042l2.906.617a1.214 1.214 0 0 1 1.108-.701zM9.25 12C8.561 12 8 12.562 8 13.25c0 .687.561 1.248 1.25 1.248.687 0 1.248-.561 1.248-1.249 0-.688-.561-1.249-1.249-1.249zm5.5 0c-.687 0-1.248.561-1.248 1.25 0 .687.561 1.248 1.249 1.248.688 0 1.249-.561 1.249-1.249 0-.687-.562-1.249-1.25-1.249zm-5.466 3.99a.327.327 0 0 0-.231.094.33.33 0 0 0 0 .463c.842.842 2.484.913 2.961.913.477 0 2.105-.056 2.961-.913a.361.361 0 0 0 .029-.463.33.33 0 0 0-.464 0c-.547.533-1.684.73-2.512.73-.828 0-1.979-.196-2.512-.73a.326.326 0 0 0-.232-.095z" />
        </svg>
      );
    default:
      return (
        <span className="demo-logo" aria-hidden="true">
          <span /><span /><span />
        </span>
      );
  }
}
