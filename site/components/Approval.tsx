'use client';

import { useState } from 'react';

/** What a person sees when a script reaches something that can change data. */
export function Approval() {
  const [answer, setAnswer] = useState<'yes' | 'no'>();
  return (
    <div className="approval">
      <h3>
        {answer === 'yes' ? 'Order placed' : answer === 'no' ? 'Nothing was sent' : 'Place this order?'}
      </h3>
      <dl>
        <div>
          <dt>Store</dt>
          <dd>Harbour Street</dd>
        </div>
        <div>
          <dt>Items</dt>
          <dd>Grilled sardines</dd>
        </div>
        <div>
          <dt>Operation</dt>
          <dd>shop.createOrders</dd>
        </div>
      </dl>
      {answer ? (
        <div className="choice">
          <p role="status">
            {answer === 'yes'
              ? 'Sent exactly once. The next order asks again.'
              : 'Your agent is told that you said no.'}
          </p>
          <button type="button" className="quiet" onClick={() => setAnswer(undefined)}>
            Ask again
          </button>
        </div>
      ) : (
        <div className="choice">
          <button type="button" onClick={() => setAnswer('yes')}>
            Allow once
          </button>
          <button type="button" className="quiet" onClick={() => setAnswer('no')}>
            Do not allow
          </button>
        </div>
      )}
    </div>
  );
}
