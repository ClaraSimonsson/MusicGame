import { render, screen } from '@testing-library/react';
import App from './App';

test('renders room setup', () => {
  render(<App />);
  expect(screen.getByRole('heading', { name: /guess your music timeline/i })).toBeInTheDocument();
});
