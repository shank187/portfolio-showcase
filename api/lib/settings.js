// Site settings the owner controls from the admin panel, read by the public pages at runtime.
'use strict';
const { text } = require('./http');

const DEFAULTS = {
  available: true,
  status: 'Open to internships and junior roles',
  announcement: '',
  announcementLink: '',
  roomEnabled: true,
  contactEnabled: true,
};

/** Keep only known keys, with the right types and lengths. */
function sanitize(input) {
  const out = { ...DEFAULTS };
  if (!input || typeof input !== 'object') return out;
  if (typeof input.available === 'boolean') out.available = input.available;
  if (typeof input.roomEnabled === 'boolean') out.roomEnabled = input.roomEnabled;
  if (typeof input.contactEnabled === 'boolean') out.contactEnabled = input.contactEnabled;
  if (typeof input.status === 'string') out.status = text(input.status, 80) || DEFAULTS.status;
  if (typeof input.announcement === 'string') out.announcement = text(input.announcement, 160);
  if (typeof input.announcementLink === 'string') {
    const link = text(input.announcementLink, 200);
    // Only site paths or https links: never javascript: or data: URLs.
    out.announcementLink = /^(\/(?![/\\])[^\s]*|https:\/\/[^\s]+)$/.test(link) ? link : '';
  }
  return out;
}

module.exports = { DEFAULTS, sanitize };
