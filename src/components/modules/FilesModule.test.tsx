import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlatformStoresContext, createPlatformStores } from '../../stores/platformStores';
import { FilesModule } from './FilesModule';

function renderFilesPage(isRealMode: boolean): string {
  const registry = createPlatformStores(isRealMode);
  return renderToStaticMarkup(
    React.createElement(
      PlatformStoresContext.Provider,
      { value: registry },
      React.createElement(FilesModule)
    )
  );
}

test('real 模式文件页不渲染「登记存证」入口，demo 仍保留', () => {
  const real = renderFilesPage(true);
  assert.match(real, /data-testid="files-main-list"/);
  assert.doesNotMatch(real, /files-register-evidence-btn/);
  assert.doesNotMatch(real, />登记存证</);

  const demo = renderFilesPage(false);
  assert.match(demo, /data-testid="files-main-list"/);
  assert.match(demo, /files-register-evidence-btn/);
  assert.match(demo, />登记存证</);
});
