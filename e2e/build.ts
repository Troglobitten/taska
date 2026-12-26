import { build } from 'vite';

export default async () => { if (process.env.SKIP_BUILD !== 'yes') await build({ logLevel: 'warn' }); };
