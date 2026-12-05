import React from 'react';
import { Attachment } from '@message-ui/components';

// One card of a FreshyMart briefing, rendered by Keiki's card service (Satori:
// inline styles and flexbox only, and only the fonts Keiki provides).
// The avatar placeholder in the footer is replaced with a data URI by cards/publish.ts.

type CardProps = {
  kicker: string;
  title: string;
  stat?: string;
  statLabel?: string;
  body: string;
  source?: string;
  slideNumber: number;
  totalSlides: number;
};

const GREEN = '#14532d';
const LEAF = '#1f7a45';
const CREAM = '#f6f3ea';
const INK = '#17211b';
const MUTED = '#5f6b62';

export default function BriefingCard(props: CardProps) {
  const dots = [];
  for (let i = 1; i <= props.totalSlides; i++) {
    dots.push(
      <div
        key={i}
        style={{
          width: i === props.slideNumber ? 28 : 10,
          height: 10,
          borderRadius: 5,
          marginLeft: 6,
          backgroundColor: i === props.slideNumber ? LEAF : '#cfd8cf',
        }}
      />,
    );
  }
  return (
    <Attachment style={{ display: 'flex', flexDirection: 'column', width: 690, height: 920, backgroundColor: CREAM }}>
      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: 96,
          paddingLeft: 48,
          paddingRight: 48,
          backgroundColor: GREEN,
        }}
      >
        <div style={{ display: 'flex', color: '#ffffff', fontFamily: 'TWK Lausanne', fontSize: 26, fontWeight: 500, letterSpacing: 3 }}>
          FRESHYMART
        </div>
        <div style={{ display: 'flex', color: '#b9d8c2', fontFamily: 'TWK Lausanne', fontSize: 22 }}>
          {props.slideNumber + ' / ' + props.totalSlides}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', flexGrow: 1, paddingTop: 56, paddingLeft: 48, paddingRight: 48 }}>
        <div style={{ display: 'flex', color: LEAF, fontFamily: 'TWK Lausanne', fontSize: 22, fontWeight: 500, letterSpacing: 3 }}>
          {props.kicker.toUpperCase()}
        </div>
        <div style={{ display: 'flex', marginTop: 14, color: INK, fontFamily: 'Louize', fontSize: 56, lineHeight: 1.1 }}>
          {props.title}
        </div>

        {props.stat ? (
          <div style={{ display: 'flex', flexDirection: 'column', marginTop: 44 }}>
            <div style={{ display: 'flex', color: GREEN, fontFamily: 'Louize', fontSize: 132, fontWeight: 500, lineHeight: 1 }}>
              {props.stat}
            </div>
            {props.statLabel ? (
              <div style={{ display: 'flex', marginTop: 12, color: LEAF, fontFamily: 'TWK Lausanne', fontSize: 30, fontWeight: 500 }}>
                {props.statLabel}
              </div>
            ) : null}
          </div>
        ) : null}

        <div style={{ display: 'flex', marginTop: props.stat ? 36 : 40, color: INK, fontFamily: 'TWK Lausanne', fontSize: props.stat ? 30 : 38, lineHeight: 1.35 }}>
          {props.body}
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: 112,
          marginLeft: 48,
          marginRight: 48,
          borderTop: '2px solid #dfe5dc',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center' }}>
          <img src="__LEPPY_AVATAR__" width={52} height={52} style={{ borderRadius: 26 }} />
          <div style={{ display: 'flex', flexDirection: 'column', marginLeft: 14 }}>
            <div style={{ display: 'flex', color: INK, fontFamily: 'TWK Lausanne', fontSize: 22, fontWeight: 500 }}>Leppy</div>
            {props.source ? (
              <div style={{ display: 'flex', color: MUTED, fontFamily: 'TWK Lausanne', fontSize: 18 }}>{props.source}</div>
            ) : null}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center' }}>{dots}</div>
      </div>
    </Attachment>
  );
}
