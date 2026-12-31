import {providers} from './queue.js?v=5';
export function badge(provider) {
  const chip = document.createElement('span');
  chip.className='service '+provider;
  // Icons use fixed shapes; all user-supplied text is set via textContent.
  if (provider==='youtube') chip.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 18"><rect y="1" width="24" height="16" rx="5" fill="#ed1016"/><path d="m10 5 6.5 4L10 13Z" fill="#fff"/></svg>';
  if (provider==='nico') chip.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 20"><g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"><rect x="2.3" y="5" width="19.4" height="12.3" rx="2"/><path d="m8 1.4 4 3.5 4-3.5m-10 17v-1m12 1v-1"/></g></svg>';
  chip.append(providers[provider]);
  return chip;
}
