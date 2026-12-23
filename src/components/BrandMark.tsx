import { motion } from 'motion/react';

const CORNERS = [
  'M10 30V18a8 8 0 0 1 8-8h12',
  'M70 10h12a8 8 0 0 1 8 8v12',
  'M90 70v12a8 8 0 0 1-8 8H70',
  'M30 90H18a8 8 0 0 1-8-8V70',
];

/** The Framewright mark: viewfinder corners around a record dot. */
export const BrandMark = ({ size = 48, live = false }: { size?: number; live?: boolean }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 100 100"
    fill="none"
    aria-hidden="true"
    className={live ? 'fw-mark-live' : undefined}
  >
    <g className="fw-corners" stroke="var(--primary)" strokeWidth="9" strokeLinecap="round">
      {CORNERS.map((d, i) => (
        <motion.path
          key={d}
          d={d}
          initial={{ pathLength: 0, opacity: 0 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ delay: i * 0.08, duration: 0.5, ease: 'easeOut' }}
        />
      ))}
    </g>
    <motion.g
      initial={{ scale: 0 }}
      animate={{ scale: 1 }}
      transition={{ delay: 0.45, type: 'spring', stiffness: 320, damping: 16 }}
    >
      <circle className="fw-dot" cx="50" cy="50" r="17" fill="var(--color-sf-red)" />
    </motion.g>
  </svg>
);
