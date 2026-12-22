import { describe, expect, it } from 'vitest';
import { APP_LINK_SCHEME, findAppLinkInArgv, parseAppLink } from './app-link';

describe('app links', () => {
  it('use their own scheme, separate from the internal forture:// file protocol', () => {
    expect(APP_LINK_SCHEME).toBe('forture-app');
  });

  it('read a sign-in callback', () => {
    expect(parseAppLink('forture-app://sign-in')).toEqual({ type: 'sign-in' });
    expect(parseAppLink('forture-app://sign-in/')).toEqual({ type: 'sign-in' });
  });

  it('read an "Open in Forture" link for a Director recording', () => {
    expect(
      parseAppLink('forture-app://director/demos/6f1c2a3b-1111-4222-8333-944455556666/open'),
    ).toEqual({ type: 'open-director-demo', demoId: '6f1c2a3b-1111-4222-8333-944455556666' });
  });

  it('ignore anything else, including look-alike schemes and malformed ids', () => {
    for (const url of [
      'forture://sign-in',
      'https://forture.invalid/sign-in',
      'forture-app://unknown',
      'forture-app://director/demos/not-a-uuid/open',
      'forture-app://director/demos/../../etc/open',
      'not a url',
      '',
    ]) {
      expect(parseAppLink(url)).toBeNull();
    }
  });

  it('find the link a second instance or a cold start was handed on the command line', () => {
    expect(findAppLinkInArgv(['/Applications/Forture', '--flag', 'forture-app://sign-in'])).toBe(
      'forture-app://sign-in',
    );
    expect(findAppLinkInArgv(['/usr/bin/forture'])).toBeNull();
  });
});
