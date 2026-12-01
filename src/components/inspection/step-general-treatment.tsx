"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { MediaGallery, type MediaRecord } from "@/components/inspection/media-gallery";
import { PhotoCapture } from "@/components/inspection/photo-capture";
import { ProvenanceBadge } from "@/components/prefill/provenance-badge";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import {
  FormCheckboxRow,
  FormControl,
  FormDescription,
  FormField,
  FormFieldGroup,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { CONDITION_OPTIONS, GP402_SYSTEM_TYPES } from "@/lib/constants/inspection";
import type { InspectionFormData } from "@/types/inspection";

const SECTION_NAME = "general-treatment";

interface StepGeneralTreatmentProps {
  inspectionId: string;
  /** Review page, completed/sent: disables every control and hides upload/AI actions */
  readOnly?: boolean;
}

// First 6 are common GP 4.02 types; GP 4.03+ are rarely used
const COMMON_SYSTEM_TYPES = GP402_SYSTEM_TYPES.slice(0, 6);
const RARE_SYSTEM_TYPES = GP402_SYSTEM_TYPES.slice(6);

export function StepGeneralTreatment({ inspectionId, readOnly = false }: StepGeneralTreatmentProps) {
  const form = useFormContext<InspectionFormData>();
  const showAlternative = useWatch({ control: form.control, name: "generalTreatment.alternativeSystem" });
  const [showAllTypes, setShowAllTypes] = useState(false);
  const [media, setMedia] = useState<MediaRecord[]>([]);
  const [mediaLoading, setMediaLoading] = useState(true);

  // Auto-expand if any rare type is already selected
  const selectedTypes = useWatch({ control: form.control, name: "generalTreatment.systemTypes" }) ?? [];
  useEffect(() => {
    if (!showAllTypes && RARE_SYSTEM_TYPES.some((t) => selectedTypes.includes(t.value))) {
      setShowAllTypes(true);
    }
  }, [selectedTypes, showAllTypes]);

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
      {/* GP 4.02+ System Type Checkboxes */}
      <section className="space-y-4">
        {/* One field path, many checkboxes: the group owns the badge + suggestion chip */}
        <FormFieldGroup
          name="generalTreatment.systemTypes"
          label="General Treatment & Disposal Type"
          labelAs="h3"
          labelClassName="text-lg font-medium"
          description={
            <FormDescription>
              Select all system types that apply to this facility (GP 4.02 - 4.23).
            </FormDescription>
          }
          className="space-y-4"
        >
          <div className="space-y-2">
            {COMMON_SYSTEM_TYPES.map((systemType) => (
              <FormField
                key={systemType.value}
                control={form.control}
                name="generalTreatment.systemTypes"
                render={({ field }) => (
                  <FormItem>
                    <FormCheckboxRow
                      labelClassName="leading-snug"
                      control={
                        <Checkbox
                          checked={field.value?.includes(systemType.value)}
                          onCheckedChange={(checked) => {
                            const current = field.value ?? [];
                            field.onChange(
                              checked
                                ? [...current, systemType.value]
                                : current.filter((v: string) => v !== systemType.value),
                            );
                          }}
                        />
                      }
                    >
                      {systemType.label}
                    </FormCheckboxRow>
                  </FormItem>
                )}
              />
            ))}

            <div className="flex items-center justify-between rounded-lg border border-dashed p-3">
              <span className="text-sm text-muted-foreground">GP 4.03 - 4.23 Alternative Types</span>
              <Switch
                checked={showAllTypes}
                onCheckedChange={setShowAllTypes}
                aria-label="Show alternative system types"
              />
            </div>

            {showAllTypes &&
              RARE_SYSTEM_TYPES.map((systemType) => (
                <FormField
                  key={systemType.value}
                  control={form.control}
                  name="generalTreatment.systemTypes"
                  render={({ field }) => (
                    <FormItem>
                      <FormCheckboxRow
                        labelClassName="leading-snug"
                        control={
                          <Checkbox
                            checked={field.value?.includes(systemType.value)}
                            onCheckedChange={(checked) => {
                              const current = field.value ?? [];
                              field.onChange(
                                checked
                                  ? [...current, systemType.value]
                                  : current.filter((v: string) => v !== systemType.value),
                              );
                            }}
                          />
                        }
                      >
                        {systemType.label}
                      </FormCheckboxRow>
                    </FormItem>
                  )}
                />
              ))}
          </div>
        </FormFieldGroup>
      </section>

      <Separator />

      {/* Performance Assurance Plan */}
      <section className="space-y-4">
        <h3 className="text-lg font-medium">Performance Assurance Plan</h3>
        <FormField
          control={form.control}
          name="generalTreatment.hasPerformanceAssurancePlan"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-base">Performance Assurance Plan Required?</FormLabel>
              <FormControl>
                <ButtonGroup
                  options={[
                    { value: "yes", label: "Yes" },
                    { value: "no", label: "No" },
                  ]}
                  value={field.value}
                  onChange={field.onChange}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </section>

      <Separator />

      {/* Alternative Treatment System Toggle (FORM-02) */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="space-y-1">
            {/* The Switch has no FormLabel, so the provenance badge sits beside the heading
                (the FormFieldGroup pattern); the chip is still rendered by the FormItem. */}
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-medium">Alternative Treatment System</h3>
              <ProvenanceBadge fieldPath="generalTreatment.alternativeSystem" />
            </div>
            <p className="text-sm text-muted-foreground">
              Show fields for non-standard system types
            </p>
          </div>
          <FormField
            control={form.control}
            name="generalTreatment.alternativeSystem"
            render={({ field }) => (
              <FormItem>
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    aria-label="Toggle alternative treatment system fields"
                  />
                </FormControl>
              </FormItem>
            )}
          />
        </div>

        {showAlternative && (
          <div className="space-y-4 border-l-2 border-primary/20 pl-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="generalTreatment.altSystemManufacturer"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-base">Manufacturer</FormLabel>
                    <FormControl>
                      <Input {...field} className="min-h-[48px]" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="generalTreatment.altSystemModel"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-base">Model</FormLabel>
                    <FormControl>
                      <Input {...field} className="min-h-[48px]" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="generalTreatment.altSystemCapacity"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-base">Capacity (GPD)</FormLabel>
                    <FormControl>
                      <Input {...field} className="min-h-[48px]" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="generalTreatment.altSystemDateInstalled"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-base">Date Installed</FormLabel>
                    <FormControl>
                      <Input {...field} type="date" className="min-h-[48px]" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="generalTreatment.altSystemCondition"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-base">System Condition</FormLabel>
                    <FormControl>
                      <ButtonGroup
                        options={CONDITION_OPTIONS}
                        value={field.value}
                        onChange={field.onChange}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="generalTreatment.altSystemNotes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base">Notes</FormLabel>
                  <FormControl>
                    <Textarea
                      {...field}
                      rows={3}
                      className="min-h-[48px]"
                      placeholder="Additional notes about the alternative system"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        )}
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
