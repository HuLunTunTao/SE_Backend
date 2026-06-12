import { Elysia, t } from 'elysia';

import { issueAltchaChallenge } from './altcha.service';
import { respond } from '../../utils/respond';

const altchaApp = new Elysia({ prefix: '/altcha' }).post(
  '/challenges',
  async ({ body }) => respond(await issueAltchaChallenge(body.session_id, body.ticket)),
  {
    body: t.Object({
      session_id: t.String({ minLength: 1, maxLength: 100 }),
      ticket: t.String({ minLength: 1, maxLength: 100 }),
    }),
  },
);

export default altchaApp;
