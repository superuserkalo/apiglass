import { ImageResponse } from 'next/og';

export const alt = 'apiglass: an API for software without one';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function Image() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 72,
        background: '#0b0d0e',
        color: '#ffffff',
      }}
    >
      <div style={{ display: 'flex', fontSize: 40 }}>apiglass</div>
      <div style={{ display: 'flex', fontSize: 104, lineHeight: 1.02, letterSpacing: -4, maxWidth: 1000 }}>
        An API for software without one
      </div>
      <div style={{ display: 'flex', fontSize: 32, color: '#ff6b35' }}>
        Websites and old desktop programs, as typed operations for your agents
      </div>
    </div>,
    size,
  );
}
