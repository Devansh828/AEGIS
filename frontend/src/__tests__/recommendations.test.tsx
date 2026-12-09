import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

let mockScanState: {
  scan: {
    id: string;
    url: string;
    hostname: string;
    status: 'pending' | 'running' | 'completed' | 'failed';
    started_at: string;
    assessment_score?: number;
    assessment_coverage?: number;
    passed_checks: number;
    failed_checks: number;
    warning_checks: number;
    inconclusive_checks: number;
    highest_severity?: 'critical' | 'high' | 'medium' | 'low' | 'informational';
  } | null;
  isLoading: boolean;
  error: string | null;
  loadScan: () => Promise<void>;
} = {
  scan: {
    id: 'scan-1',
    url: 'https://api.example.com/v1',
    hostname: 'api.example.com',
    status: 'completed',
    started_at: '2026-12-06T00:00:00Z',
    assessment_score: 82,
    assessment_coverage: 90,
    passed_checks: 14,
    failed_checks: 2,
    warning_checks: 1,
    inconclusive_checks: 0,
    highest_severity: 'medium',
  },
  isLoading: false,
  error: null,
  loadScan: async () => {},
};

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u-1', email: 'analyst@example.com' },
    session: { access_token: 'tok-1' },
    loading: false,
  }),
}));

vi.mock('../hooks/useScan', () => ({
  useScan: () => mockScanState,
}));

import Recommendations from '../pages/Recommendations';

describe('Recommendations workspace', () => {
  it('renders baseline posture telemetry and section navigation for a completed scan', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/scan/scan-1/recommendations']}>
        <Routes>
          <Route path="/scan/:scanId/recommendations" element={<Recommendations />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(html).toContain('Find a stronger API fit');
    expect(html).toContain('api.example.com');
    expect(html).toContain('82');
    expect(html).toContain('90%');
    expect(html).toContain('14 passed');
    expect(html).toContain('2 failed');
    expect(html).toContain('1. Discover &amp; assess');
    expect(html).toContain('2. Evidence &amp; verdict');
    expect(html).toContain('Comparable APIs for api.example.com');
    expect(html).toContain('Which option fits best?');
  });

  it('renders a waiting callout when the scan is still running', () => {
    mockScanState = {
      ...mockScanState,
      scan: {
        ...mockScanState.scan!,
        status: 'running',
      },
    };
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/scan/scan-1/recommendations']}>
        <Routes>
          <Route path="/scan/:scanId/recommendations" element={<Recommendations />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(html).toContain('Recommendations unlock when the scan finishes');
    expect(html).toContain('View live assessment');
    expect(html).not.toContain('Comparable APIs for api.example.com');
  });
});
