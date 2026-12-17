// Stops the app and removes the QA agent's MCP config from the checkout, whatever happened.
import { emit } from 'archon:script';
import { stopApp } from '../../.shared/qa-app.ts';

stopApp();
emit({ stopped: true });
