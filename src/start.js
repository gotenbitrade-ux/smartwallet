import { createApp } from './app.js';
import { createWeb } from './web.js';

const app = createApp();
createWeb(app).listen(app.cfg.port, () => console.log('web di port', app.cfg.port));
app.start();
