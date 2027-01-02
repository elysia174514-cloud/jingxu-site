// Separate, authenticated endpoint. Retain the existing /api/jobs and /api/worker handlers.
import {onRequest as route} from '../../../studio/[[path]].js';
export const onRequest = context => route(context);
