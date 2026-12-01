"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormContext } from "react-hook-form";
import { MediaGallery, type MediaRecord } from "@/components/inspection/media-gallery";
import { PhotoCapture } from "@/components/inspection/photo-capture";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { ACTUAL_FLOW_EVALUATION, DESIGN_FLOW_BASIS } from "@/lib/constants/inspection";
import type { InspectionFormData } from "@/types/inspection";

const SECTION_NAME = "design-flow";

interface StepDesignFlowProps {
  inspectionId: string;
  /** Review page, completed/sent: disables every control and hides upload/AI actions */
  readOnly?: boolean;
}

export function StepDesignFlow({ inspectionId, readOnly = false }: StepDesignFlowProps) {
  const form = useFormContext<InspectionFormData>();
  const [media, setMedia] = useState<MediaRecord[]>([]);
  const [mediaLoading, setMediaLoading] = useState(true);

  useEffect(() => {
    async function loadMedia() {
      try {
        const res = await fetch(`/api/inspections/${inspectionId}/media`);
        if (res.ok) {
          const data = (await res.json()) as MediaRecord[];
          setMedia(data);
        }
      } catch {
        // Silently fail
      } finally {
        setMediaLoading(false);
      }
    }
    loadMedia();
  }, [inspectionId]);

  const handleDeleteMedia = useCallback(
    async (mediaId: string) => {
      await fetch(`/api/inspections/${inspectionId}/media`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mediaId }),
      });
      setMedia((prev) => prev.filter((m) => m.id !== mediaId));
    },
    [inspectionId],
  );

  const handleLabelUpdate = useCallback((mediaId: string, newLabel: string) => {
    setMedia((prev) => prev.map((m) => (m.id === mediaId ? { ...m, label: newLabel } : m)));
  }, []);

  const handleDescriptionUpdate = useCallback((mediaId: string, newDescription: string) => {
    setMedia((prev) => prev.map((m) => (m.id === mediaId ? { ...m, description: newDescription } : m)));
  }, []);

  return (
    <fieldset disabled={readOnly} className="min-w-0 space-y-8">
      {/* 3A: Estimated Design Flow */}
      <section className="space-y-4">
        <h3 className="text-lg font-medium">Section 3A: Estimated Design Flow</h3>
        <FormField
          control={form.control}
          name="designFlow.estimatedDesignFlow"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-base">Estimated Design Flow (GPD)</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  className="min-h-[48px]"
                  type="number"
                  min="0"
                  placeholder="Gallons per day"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </section>

      <Separator />

      {/* 3B: Basis for Design Flow */}
      <section className="space-y-4">
        <h3 className="text-lg font-medium">Section 3B: Basis for Design Flow</h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="designFlow.designFlowBasis"
            render={({ field }) => (
              <FormItem className="sm:col-span-2">
                <FormLabel className="text-base">Basis for Design Flow</FormLabel>
                <FormControl>
                  <ButtonGroup
                    options={DESIGN_FLOW_BASIS}
                    value={field.value}
                    onChange={field.onChange}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="designFlow.numberOfBedrooms"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-base">Number of Bedrooms</FormLabel>
                <FormControl>
                  <Input {...field} className="min-h-[48px]" type="number" min="0" />
                </FormControl>
                <FormDescription>Standard: 150 GPD per bedroom</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="designFlow.fixtureCount"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-base">Fixture Count</FormLabel>
                <FormControl>
                  <Input {...field} className="min-h-[48px]" type="number" min="0" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="designFlow.nonDwellingGpd"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-base">Non-Dwelling GPD</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    className="min-h-[48px]"
                    type="number"
                    min="0"
                    placeholder="If applicable"
                  />
                </FormControl>
                <FormDescription>Additional flow from non-dwelling sources</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
      </section>

      <Separator />

      {/* 3D: Actual Flow Evaluation */}
      <section className="space-y-4">
        <h3 className="text-lg font-medium">Section 3D: Actual Flow Evaluation</h3>
        <FormField
          control={form.control}
          name="designFlow.actualFlowEvaluation"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-base">Actual Flow Evaluation</FormLabel>
              <FormControl>
                <ButtonGroup
                  options={ACTUAL_FLOW_EVALUATION}
                  value={field.value}
                  onChange={field.onChange}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="designFlow.designFlowComments"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-base">Comments</FormLabel>
              <FormControl>
                <Textarea
                  {...field}
                  rows={4}
                  className="min-h-[48px]"
                  placeholder="Additional comments on design flow calculations"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </section>

      <Separator className="my-6" />

      {/* Per-section photo attachment */}
      <div className="space-y-4">
        <h3 className="text-base font-medium">Photos</h3>
        <MediaGallery
          inspectionId={inspectionId}
          section={SECTION_NAME}
          media={media.filter((m) => m.label === SECTION_NAME && m.type === "photo")}
          loading={mediaLoading}
          onDelete={handleDeleteMedia}
          onLabelUpdate={handleLabelUpdate}
          onDescriptionUpdate={handleDescriptionUpdate}
        />
        <PhotoCapture
          inspectionId={inspectionId}
          section={SECTION_NAME}
          onUploadComplete={(newMedia) => setMedia((prev) => [...prev, newMedia])}
          readOnly={readOnly}
        />
      </div>
    </fieldset>
  );
}
