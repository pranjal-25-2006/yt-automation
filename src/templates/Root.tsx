import React from 'react'
import { Composition } from 'remotion'
import type { RenderInput } from '../shared/templates'
import { ASPECT_LIST, ASPECT_SIZES, FPS, TEMPLATE_IDS, compositionId, durationInFrames, sampleProps } from '../shared/templates'
import { TemplateVideo } from './templates'

/** 15 compositions: each template at 9:16, 1:1 and 4:5. Real props come in as input props. */
export const Root: React.FC = () => (
  <>
    {TEMPLATE_IDS.flatMap((template) =>
      ASPECT_LIST.map((aspect) => (
        <Composition
          key={compositionId(template, aspect)}
          id={compositionId(template, aspect)}
          component={TemplateVideo as unknown as React.FC<Record<string, unknown>>}
          fps={FPS}
          width={ASPECT_SIZES[aspect].width}
          height={ASPECT_SIZES[aspect].height}
          durationInFrames={FPS * 5}
          defaultProps={{ template, props: sampleProps(template, {}), assets: {}, captions: {} } as unknown as Record<string, unknown>}
          calculateMetadata={({ props }) => ({ durationInFrames: durationInFrames(props as unknown as RenderInput) })}
        />
      ))
    )}
  </>
)
