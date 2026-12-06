import React from 'react';

const logoModules = import.meta.glob('../../logo/*.{png,jpg,jpeg,webp,avif,svg}', {
  eager: true,
  import: 'default',
}) as Record<string, string>;

const DEFAULT_LOGO_FILENAME = '/smart-healthcare-logo.svg';

function resolveBrandLogoUrl(): string | undefined {
  const entries = Object.entries(logoModules).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return undefined;

  const customEntry = entries.find(([path]) => !path.endsWith(DEFAULT_LOGO_FILENAME));
  return (customEntry ?? entries[0])[1];
}

export const brandLogoUrl = resolveBrandLogoUrl();

export function syncBrandFavicon(): void {
  if (typeof document === 'undefined' || !brandLogoUrl) return;
  let link = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.href = brandLogoUrl;
}

export type BrandLogoSize = 'sm' | 'md' | 'lg' | 'xl';
export type BrandLogoSurface = 'light' | 'dark' | 'plain';

export interface BrandLogoProps {
  size?: BrandLogoSize;
  surface?: BrandLogoSurface;
  alt?: string;
  className?: string;
}

const SIZE_CLASSES: Record<BrandLogoSize, string> = {
  sm: 'w-8 h-8 rounded-lg',
  md: 'w-10 h-10 rounded-xl',
  lg: 'w-11 h-11 rounded-xl',
  xl: 'w-14 h-14 rounded-2xl',
};

const SURFACE_CLASSES: Record<BrandLogoSurface, string> = {
  light: 'bg-white/95 shadow-sm ring-1 ring-[#006a41]/12 p-0.5',
  dark: 'bg-white/95 shadow-sm ring-1 ring-white/40 p-0.5',
  plain: 'bg-transparent',
};

const DefaultLogoMark: React.FC = () => (
  <svg
    viewBox="0 0 128 128"
    fill="none"
    className="h-full w-full"
    aria-hidden="true"
  >
    <rect x="4" y="4" width="120" height="120" rx="30" fill="#006a41" />
    <circle cx="96" cy="30" r="6.5" fill="#8ef8bb" />
    <rect x="50" y="24" width="28" height="80" rx="9" fill="#ffffff" />
    <rect x="24" y="50" width="80" height="28" rx="9" fill="#ffffff" />
    <path
      d="M31 64H45.5L52.5 49L60.5 79L69 45.5L76 69L81.5 64H96"
      stroke="#006a41"
      strokeWidth="5.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'md',
  surface = 'light',
  alt = 'Smart Healthcare',
  className = '',
}) => {
  return (
    <div
      className={`inline-flex items-center justify-center overflow-hidden shrink-0 ${SIZE_CLASSES[size]} ${SURFACE_CLASSES[surface]} ${className}`.trim()}
    >
      {brandLogoUrl ? (
        <img
          src={brandLogoUrl}
          alt={alt}
          className="h-full w-full object-contain rounded-[inherit]"
        />
      ) : (
        <DefaultLogoMark />
      )}
    </div>
  );
};
