import { createPixelWorkbench } from './pixel-workbench.mjs';

export const fixtureHandlers = {};

function hydrateOpsQueues(props) {
  return createPixelWorkbench(props);
}

export default {
  id: 'pixel',
  label: '像素管理',
  roles: ['A', 'B'],
  hydrateOpsQueues
};
