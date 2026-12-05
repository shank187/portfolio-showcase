// GET /api/github-activity (public): the owner's GitHub contribution calendar.
// Served from the server's daily copy; on failure the page keeps its build snapshot.
'use strict';
const { contributions } = require('../lib/github');
const { reply } = require('../lib/http');

module.exports = async function (context) {
  try {
    const data = await contributions();
    context.res = {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=900, s-maxage=3600',
      },
      body: data,
    };
  } catch (error) {
    context.log.warn('github-activity', error.message);
    reply(context, 503, { error: 'github unavailable' });
  }
};
