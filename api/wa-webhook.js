import {getApi} from '../server/vercel-api.js';
import {webHandler} from '../server/whatsapp/webhook.js';
export default {fetch:webHandler(async()=>(await getApi()).pilot)};
