#!/usr/bin/env node
import { createBrowserHelpers } from '../src/browser-steps.mjs';
try {
  if(process.argv.length!==3||process.argv[2]!=='emit')throw Error('Usage: node bin/browser-steps.mjs emit');
  process.stdout.write('('+createBrowserHelpers.toString()+')()\n');
}catch(error){console.error(JSON.stringify({ok:false,error:error.message}));process.exitCode=1;}
