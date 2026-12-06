import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BrandLogo, brandLogoUrl, syncBrandFavicon } from '../shared/ui/BrandLogo';

describe('BrandLogo', () => {
  it('loads the default logo from src/logo and renders an accessible image', () => {
    expect(brandLogoUrl).toBeTruthy();

    render(<BrandLogo size="lg" />);
    const img = screen.getByRole('img', { name: 'Smart Healthcare' });
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute('src', brandLogoUrl);
  });

  it('syncs the document favicon href with brandLogoUrl', () => {
    document.head.innerHTML = '<link rel="icon" href="/old.ico" />';
    syncBrandFavicon();
    const link = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe(brandLogoUrl);
  });
});
