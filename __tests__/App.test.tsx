/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

test('renders the login screen when nobody is logged in', async () => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    renderer = ReactTestRenderer.create(<App />);
  });
  const texts = renderer.root
    .findAll((n) => (n.type as unknown) === 'Text')
    .map((n) => [].concat(n.props.children).join(''));
  expect(texts).toEqual(expect.arrayContaining(['CorsMobility', 'Login', 'Register', 'Server address']));
  // Login screen shows the server/database connection pill.
  expect(renderer.root.findAll((n) => typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith('Server ')).length).toBeGreaterThan(0);
  await ReactTestRenderer.act(async () => {
    renderer.unmount(); // stops the health-check timer
  });
});
