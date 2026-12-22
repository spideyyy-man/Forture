import { describe, expect, it } from 'vitest';
import { APP_LINK_SCHEME, findAppLinkInArgv, parseAppLink } from './app-link';

describe('app links', () => {
  it('use their own scheme, separate from the internal framewright:// file protocol', () => {
    expect(APP_LINK_SCHEME).toBe('framewright-app');
  });

  it('read a sign-in callback', () => {
    expect(parseAppLink('framewright-app://sign-in')).toEqual({ type: 'sign-in' });
    expect(parseAppLink('framewright-app://sign-in/')).toEqual({ type: 'sign-in' });
  });

  it('read an "Open in Framewright" link for a Director recording', () => {
    expect(
      parseAppLink('framewright-app://director/demos/6f1c2a3b-1111-4222-8333-944455556666/open'),
    ).toEqual({ type: 'open-director-demo', demoId: '6f1c2a3b-1111-4222-8333-944455556666' });
  });

  it('ignore anything else, including look-alike schemes and malformed ids', () => {
    for (const url of [
      'framewright://sign-in',
      'https://framewright.invalid/sign-in',
      'framewright-app://unknown',
      'framewright-app://director/demos/not-a-uuid/open',
      'framewright-app://director/demos/../../etc/open',
      'not a url',
      '',
    ]) {
      expect(parseAppLink(url)).toBeNull();
    }
  });

  it('find the link a second instance or a cold start was handed on the command line', () => {
    expect(
      findAppLinkInArgv(['/Applications/Framewright', '--flag', 'framewright-app://sign-in']),
    ).toBe('framewright-app://sign-in');
    expect(findAppLinkInArgv(['/usr/bin/framewright'])).toBeNull();
  });
});
