/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { zodResolver } from '@hookform/resolvers/zod'
import { Code2, Eye, Plus, Search, Trash2, X } from 'lucide-react'
import { Reorder } from 'motion/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import * as z from 'zod'

import { AutoGroupOrderItem } from '@/components/auto-group-order-item'
import { StaticDataTable } from '@/components/data-table/static/static-data-table'
import { EmptyState } from '@/components/empty-state'
import { JsonCodeEditor } from '@/components/json-code-editor'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Combobox } from '@/components/ui/combobox'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'

import {
  SettingsForm,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageActionsPortal } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useResetForm } from '../hooks/use-reset-form'
import { useUpdateOption } from '../hooks/use-update-option'
import { GroupSpecialUsableRulesEditor } from '../models/group-special-usable-editor'
import { safeJsonParse } from '../utils/json-parser'
import { safeNumberFieldProps } from '../utils/numeric-field'

const sectionCardClassName = 'min-w-0 shadow-none'
const sectionHeaderClassName = 'gap-2 border-b'

type GroupTabId = 'groups' | 'visibility' | 'auto'

type GroupRow = {
  _id: string
  name: string
  selectable: boolean
  description: string
}

const groupRoutingSchema = z.object({
  GroupRatio: z.string(),
  UserUsableGroups: z.string(),
  AutoGroups: z.string(),
  MaxTokenAutoGroups: z.number().int().min(1),
  DefaultUseAutoGroup: z.boolean(),
  GroupSpecialUsableGroup: z.string(),
})

type GroupRoutingFormValues = z.infer<typeof groupRoutingSchema>

type GroupRoutingSectionProps = {
  defaultValues: {
    GroupRatio: string
    UserUsableGroups: string
    AutoGroups: string
    MaxTokenAutoGroups: number
    DefaultUseAutoGroup: boolean
    'group_ratio_setting.group_special_usable_group': string
  }
}

let groupRowCounter = 0
function nextGroupRowId(): string {
  groupRowCounter += 1
  return `grp_${groupRowCounter}`
}

function parseRatioMap(value: string): Record<string, number> {
  return safeJsonParse<Record<string, number>>(value, {
    fallback: {},
    silent: true,
  })
}

function parseUsableMap(value: string): Record<string, string> {
  return safeJsonParse<Record<string, string>>(value, {
    fallback: {},
    silent: true,
  })
}

function normalizeJson(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return fallback
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    return trimmed
  }
}

function buildRows(groupRatio: string, userUsableGroups: string): GroupRow[] {
  const ratioMap = parseRatioMap(groupRatio)
  const usableMap = parseUsableMap(userUsableGroups)
  const names = new Set([...Object.keys(ratioMap), ...Object.keys(usableMap)])
  return [...names].map((name) => ({
    _id: nextGroupRowId(),
    name,
    selectable: Object.hasOwn(usableMap, name),
    description: String(usableMap[name] ?? ''),
  }))
}

function serializeRows(
  rows: GroupRow[],
  existingRatioJson: string
): { GroupRatio: string; UserUsableGroups: string } {
  const existingRatios = parseRatioMap(existingRatioJson)
  const groupRatio: Record<string, number> = {}
  const userUsableGroups: Record<string, string> = {}

  for (const row of rows) {
    const name = row.name.trim()
    if (!name) continue
    // Keep GroupRatio populated so middleware/auth.go ContainsGroupRatio passes.
    const existing = Number(existingRatios[name])
    groupRatio[name] = Number.isFinite(existing) ? existing : 1
    if (row.selectable) {
      userUsableGroups[name] = row.description
    }
  }

  return {
    GroupRatio: JSON.stringify(groupRatio, null, 2),
    UserUsableGroups: JSON.stringify(userUsableGroups, null, 2),
  }
}

function rowSignature(groupRatio: string, userUsableGroups: string): string {
  return JSON.stringify({
    keys: Object.keys(parseRatioMap(groupRatio)).sort(),
    usable: parseUsableMap(userUsableGroups),
  })
}

function rowsToSignature(rows: GroupRow[]): string {
  const names = new Set<string>()
  const usable: Record<string, string> = {}
  for (const row of rows) {
    const name = row.name.trim()
    if (!name) continue
    names.add(name)
    if (row.selectable) {
      usable[name] = row.description
    }
  }
  return JSON.stringify({
    keys: [...names].sort(),
    usable,
  })
}

export function GroupRoutingSection(props: GroupRoutingSectionProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const updateOption = useUpdateOption()
  const [editMode, setEditMode] = useState<'visual' | 'json'>('visual')
  const [activeTab, setActiveTab] = useState<GroupTabId>('groups')
  const [search, setSearch] = useState('')

  const initialValues = useMemo<GroupRoutingFormValues>(
    () => ({
      GroupRatio: normalizeJson(props.defaultValues.GroupRatio, '{}'),
      UserUsableGroups: normalizeJson(
        props.defaultValues.UserUsableGroups,
        '{}'
      ),
      AutoGroups: normalizeJson(props.defaultValues.AutoGroups, '[]'),
      MaxTokenAutoGroups: Math.max(
        1,
        Number(props.defaultValues.MaxTokenAutoGroups) || 1
      ),
      DefaultUseAutoGroup: Boolean(props.defaultValues.DefaultUseAutoGroup),
      GroupSpecialUsableGroup: normalizeJson(
        props.defaultValues['group_ratio_setting.group_special_usable_group'],
        '{}'
      ),
    }),
    [props.defaultValues]
  )

  const form = useForm<GroupRoutingFormValues>({
    resolver: zodResolver(groupRoutingSchema),
    defaultValues: initialValues,
  })

  useResetForm(form, initialValues)

  const watched = useWatch({ control: form.control })
  const currentGroupRatio = watched.GroupRatio ?? initialValues.GroupRatio
  const currentUsableGroups =
    watched.UserUsableGroups ?? initialValues.UserUsableGroups
  const currentAutoGroups = watched.AutoGroups ?? initialValues.AutoGroups
  const currentSpecialUsable =
    watched.GroupSpecialUsableGroup ?? initialValues.GroupSpecialUsableGroup

  const [rows, setRows] = useState<GroupRow[]>(() =>
    buildRows(initialValues.GroupRatio, initialValues.UserUsableGroups)
  )

  useEffect(() => {
    const incomingSig = rowSignature(currentGroupRatio, currentUsableGroups)
    setRows((prev) => {
      if (rowsToSignature(prev) === incomingSig) return prev
      return buildRows(currentGroupRatio, currentUsableGroups)
    })
  }, [currentGroupRatio, currentUsableGroups])

  const emitRows = useCallback(
    (nextRows: GroupRow[]) => {
      setRows(nextRows)
      const serialized = serializeRows(nextRows, currentGroupRatio)
      form.setValue('GroupRatio', serialized.GroupRatio, { shouldDirty: true })
      form.setValue('UserUsableGroups', serialized.UserUsableGroups, {
        shouldDirty: true,
      })
    },
    [currentGroupRatio, form]
  )

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of rows) {
      const name = row.name.trim()
      if (!name) continue
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return [...counts.entries()]
      .filter(([, count]) => count > 1)
      .map(([name]) => name)
  }, [rows])

  const groupNames = useMemo(() => {
    const ratioMap = parseRatioMap(currentGroupRatio)
    const usableMap = parseUsableMap(currentUsableGroups)
    return [...new Set([...Object.keys(ratioMap), ...Object.keys(usableMap)])]
  }, [currentGroupRatio, currentUsableGroups])

  const autoGroupsList = useMemo(
    () =>
      safeJsonParse<string[]>(currentAutoGroups, {
        fallback: [],
        context: 'auto groups',
      }),
    [currentAutoGroups]
  )

  const autoGroupCandidates = useMemo(
    () => groupNames.filter((name) => !autoGroupsList.includes(name)),
    [groupNames, autoGroupsList]
  )

  const handleAddGroup = useCallback(() => {
    setSearch('')
    const existing = new Set(rows.map((row) => row.name))
    let index = 1
    let name = `group_${index}`
    while (existing.has(name)) {
      index += 1
      name = `group_${index}`
    }
    emitRows([
      { _id: nextGroupRowId(), name, selectable: true, description: '' },
      ...rows,
    ])
  }, [emitRows, rows])

  const handleUpdateRow = useCallback(
    (
      id: string,
      field: Exclude<keyof GroupRow, '_id'>,
      value: string | boolean
    ) => {
      emitRows(
        rows.map((row) => (row._id === id ? { ...row, [field]: value } : row))
      )
    },
    [emitRows, rows]
  )

  const handleRemoveRow = useCallback(
    (id: string) => {
      emitRows(rows.filter((row) => row._id !== id))
    },
    [emitRows, rows]
  )

  const handleAutoGroupAdd = useCallback(
    (name: string) => {
      if (!name || autoGroupsList.includes(name)) return
      form.setValue(
        'AutoGroups',
        JSON.stringify([...autoGroupsList, name], null, 2),
        { shouldDirty: true }
      )
    },
    [autoGroupsList, form]
  )

  const handleAutoGroupRemove = useCallback(
    (index: number) => {
      form.setValue(
        'AutoGroups',
        JSON.stringify(
          autoGroupsList.filter((_, i) => i !== index),
          null,
          2
        ),
        { shouldDirty: true }
      )
    },
    [autoGroupsList, form]
  )

  const handleAutoGroupMove = useCallback(
    (index: number, direction: 'up' | 'down') => {
      const next = [...autoGroupsList]
      const target = direction === 'up' ? index - 1 : index + 1
      if (target < 0 || target >= next.length) return
      ;[next[index], next[target]] = [next[target], next[index]]
      form.setValue('AutoGroups', JSON.stringify(next, null, 2), {
        shouldDirty: true,
      })
    },
    [autoGroupsList, form]
  )

  const onSave = async (values: GroupRoutingFormValues) => {
    if (duplicateNames.length > 0) {
      toast.error(
        t('Duplicate group names: {{names}}', {
          names: duplicateNames.join(', '),
        })
      )
      return
    }
    try {
      const usableMap = parseUsableMap(values.UserUsableGroups)
      const ratioMap = parseRatioMap(values.GroupRatio)
      // Ensure every group in UserUsableGroups also exists in GroupRatio.
      for (const name of Object.keys(usableMap)) {
        if (!Object.hasOwn(ratioMap, name)) {
          ratioMap[name] = 1
        }
      }
      const nextGroupRatio = JSON.stringify(ratioMap)
      const nextUsableGroups = JSON.stringify(usableMap)
      const nextAutoGroups = JSON.stringify(
        safeJsonParse<string[]>(values.AutoGroups, { fallback: [] })
      )
      const nextSpecialUsable = JSON.stringify(
        safeJsonParse<Record<string, Record<string, string>>>(
          values.GroupSpecialUsableGroup,
          { fallback: {} }
        )
      )

      const updates: Array<{ key: string; value: string | number | boolean }> =
        [
          { key: 'GroupRatio', value: nextGroupRatio },
          { key: 'UserUsableGroups', value: nextUsableGroups },
          { key: 'AutoGroups', value: nextAutoGroups },
          { key: 'MaxTokenAutoGroups', value: values.MaxTokenAutoGroups },
          { key: 'DefaultUseAutoGroup', value: values.DefaultUseAutoGroup },
          {
            key: 'group_ratio_setting.group_special_usable_group',
            value: nextSpecialUsable,
          },
        ]

      for (const update of updates) {
        await updateOption.mutateAsync(update)
      }
    } catch (error) {
      handleServerError(error)
    }
  }

  const query = search.trim().toLowerCase()
  const visibleRows = rows.filter(
    (row) =>
      !query ||
      row.name.toLowerCase().includes(query) ||
      row.description.toLowerCase().includes(query)
  )
  const isSaving = form.formState.isSubmitting || updateOption.isPending

  return (
    <SettingsSection title={t('Groups & Auto Routing')}>
      <div className='space-y-6'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <p className='text-muted-foreground text-sm'>
            {editMode === 'visual'
              ? t(
                  'Manage user groups, visibility rules, and automatic failover routing.'
                )
              : t(
                  'Edit group settings as JSON. Changes are shared with the visual editor.'
                )}
          </p>
          <Button
            variant='outline'
            size='sm'
            onClick={() =>
              setEditMode((prev) => (prev === 'visual' ? 'json' : 'visual'))
            }
          >
            {editMode === 'visual' ? (
              <>
                <Code2 className='mr-2 h-4 w-4' />
                {t('Switch to JSON')}
              </>
            ) : (
              <>
                <Eye className='mr-2 h-4 w-4' />
                {t('Switch to Visual')}
              </>
            )}
          </Button>
        </div>

        <Form {...form}>
          <SettingsPageActionsPortal>
            <Button
              type='button'
              size='sm'
              disabled={isSaving}
              onClick={form.handleSubmit(onSave, (errors) => {
                if (errors.MaxTokenAutoGroups) {
                  setEditMode('visual')
                  setActiveTab('auto')
                  requestAnimationFrame(() =>
                    form.setFocus('MaxTokenAutoGroups')
                  )
                }
              })}
            >
              {isSaving ? t('Saving...') : t('Save group settings')}
            </Button>
          </SettingsPageActionsPortal>

          {editMode === 'visual' ? (
            <Tabs
              value={activeTab}
              onValueChange={(value) => setActiveTab(value as GroupTabId)}
              className='min-w-0 gap-5'
            >
              <div className='min-w-0 overflow-x-auto pb-1'>
                <TabsList
                  aria-label={t('Group settings')}
                  className='w-full min-w-max'
                >
                  <TabsTrigger value='groups' className='px-3'>
                    {t('User Groups')}
                  </TabsTrigger>
                  <TabsTrigger value='visibility' className='px-3'>
                    {t('Group visibility')}
                  </TabsTrigger>
                  <TabsTrigger value='auto' className='px-3'>
                    {t('Auto group order')}
                  </TabsTrigger>
                </TabsList>
              </div>

              <TabsContent value='groups' keepMounted>
                <Card className={sectionCardClassName}>
                  <CardHeader className={sectionHeaderClassName}>
                    <div className='flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'>
                      <div>
                        <CardTitle>{t('User Groups')}</CardTitle>
                        <CardDescription>
                          {t(
                            'Manage available group names and whether users can select them when creating API keys.'
                          )}
                        </CardDescription>
                      </div>
                      <Button
                        type='button'
                        size='sm'
                        onClick={handleAddGroup}
                        className='sm:self-start'
                      >
                        <Plus className='mr-2 h-4 w-4' />
                        {t('Add group')}
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className='flex min-w-0 flex-col gap-4'>
                      <InputGroup className='max-w-sm'>
                        <InputGroupAddon>
                          <Search aria-hidden='true' />
                        </InputGroupAddon>
                        <InputGroupInput
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                          aria-label={t('Search groups by name or description')}
                          placeholder={t(
                            'Search groups by name or description'
                          )}
                        />
                        {search && (
                          <InputGroupAddon align='inline-end'>
                            <InputGroupButton
                              size='icon-xs'
                              aria-label={t('Clear search')}
                              onClick={() => setSearch('')}
                            >
                              <X aria-hidden='true' />
                            </InputGroupButton>
                          </InputGroupAddon>
                        )}
                      </InputGroup>

                      <StaticDataTable
                        tableClassName='min-w-[560px]'
                        tableProps={{ 'aria-label': t('User Groups') }}
                        data={visibleRows}
                        getRowKey={(row) => row._id}
                        emptyClassName='text-muted-foreground h-20 text-sm'
                        emptyContent={
                          <EmptyState
                            className='min-h-40'
                            title={
                              query
                                ? t('No results found')
                                : t(
                                    'No groups yet. Add a group to get started.'
                                  )
                            }
                            action={
                              query ? (
                                <Button
                                  variant='outline'
                                  size='sm'
                                  onClick={() => setSearch('')}
                                >
                                  {t('Clear search')}
                                </Button>
                              ) : undefined
                            }
                          />
                        }
                        columns={[
                          {
                            id: 'group',
                            header: t('Group name'),
                            className: 'min-w-44',
                            cell: (row) => (
                              <Input
                                value={row.name}
                                aria-label={t('Group name')}
                                onChange={(event) =>
                                  handleUpdateRow(
                                    row._id,
                                    'name',
                                    event.target.value
                                  )
                                }
                                aria-invalid={duplicateNames.includes(
                                  row.name.trim()
                                )}
                              />
                            ),
                          },
                          {
                            id: 'selectable',
                            header: t('User selectable'),
                            className: 'w-28 text-center',
                            cell: (row) => (
                              <div className='flex justify-center'>
                                <Checkbox
                                  checked={row.selectable}
                                  onCheckedChange={(checked) =>
                                    handleUpdateRow(
                                      row._id,
                                      'selectable',
                                      checked === true
                                    )
                                  }
                                  aria-label={t('User selectable')}
                                />
                              </div>
                            ),
                          },
                          {
                            id: 'description',
                            header: t('Description'),
                            className: 'min-w-56',
                            cell: (row) =>
                              row.selectable ? (
                                <Input
                                  value={row.description}
                                  aria-label={t('Group description')}
                                  placeholder={t('Group description')}
                                  onChange={(event) =>
                                    handleUpdateRow(
                                      row._id,
                                      'description',
                                      event.target.value
                                    )
                                  }
                                />
                              ) : (
                                <span className='text-muted-foreground px-3 text-sm'>
                                  -
                                </span>
                              ),
                          },
                          {
                            id: 'actions',
                            header: t('Actions'),
                            className: 'w-16 text-right',
                            cellClassName: 'text-right',
                            cell: (row) => (
                              <Button
                                type='button'
                                variant='ghost'
                                size='sm'
                                onClick={() => handleRemoveRow(row._id)}
                                aria-label={t('Delete')}
                              >
                                <Trash2 className='h-4 w-4' />
                              </Button>
                            ),
                          },
                        ]}
                      />

                      {duplicateNames.length > 0 && (
                        <p className='text-destructive text-sm'>
                          {t('Duplicate group names: {{names}}', {
                            names: duplicateNames.join(', '),
                          })}
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value='visibility' keepMounted>
                <GroupSpecialUsableRulesEditor
                  value={currentSpecialUsable}
                  groupOptions={groupNames}
                  onChange={(value) =>
                    form.setValue('GroupSpecialUsableGroup', value, {
                      shouldDirty: true,
                    })
                  }
                />
              </TabsContent>

              <TabsContent value='auto' keepMounted>
                <Card className={sectionCardClassName}>
                  <CardHeader className={sectionHeaderClassName}>
                    <CardTitle>{t('Auto group order')}</CardTitle>
                    <CardDescription>
                      {t(
                        'Priority order for tokens in the auto group. The system tries groups from top to bottom.'
                      )}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className='grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,0.7fr)]'>
                    <div className='flex min-w-0 flex-col gap-3'>
                      <Combobox
                        options={autoGroupCandidates.map((name) => ({
                          value: name,
                          label: name,
                        }))}
                        value=''
                        onValueChange={(value) => {
                          if (value) handleAutoGroupAdd(value)
                        }}
                        className='w-full'
                        placeholder={t('Add group')}
                        aria-label={t('Add group')}
                      />
                      {autoGroupsList.length === 0 ? (
                        <EmptyState
                          className='min-h-40'
                          title={t('No auto groups configured')}
                          description={t(
                            'Add groups in the order they should be tried.'
                          )}
                        />
                      ) : (
                        <Reorder.Group
                          as='ol'
                          axis='y'
                          values={autoGroupsList}
                          onReorder={(groups) =>
                            form.setValue(
                              'AutoGroups',
                              JSON.stringify(groups, null, 2),
                              { shouldDirty: true }
                            )
                          }
                          aria-label={t('Auto group order')}
                          className='flex flex-col gap-2'
                        >
                          {autoGroupsList.map((group, index) => (
                            <AutoGroupOrderItem
                              key={group}
                              group={group}
                              index={index}
                              count={autoGroupsList.length}
                              onMove={handleAutoGroupMove}
                              onRemove={() => handleAutoGroupRemove(index)}
                              leading={
                                <span className='text-muted-foreground w-5 shrink-0 text-center text-sm tabular-nums'>
                                  {formatNumber(index + 1, locale)}
                                </span>
                              }
                            >
                              {!groupNames.includes(group) && (
                                <StatusBadge variant='danger' copyable={false}>
                                  {t('Unknown group')}
                                </StatusBadge>
                              )}
                            </AutoGroupOrderItem>
                          ))}
                        </Reorder.Group>
                      )}
                    </div>
                    <div className='bg-muted/20 flex min-w-0 flex-col gap-4 self-start rounded-lg border p-4'>
                      <FormField
                        control={form.control}
                        name='DefaultUseAutoGroup'
                        render={({ field }) => (
                          <SettingsSwitchItem>
                            <SettingsSwitchContent>
                              <FormLabel>
                                {t('Default to auto groups')}
                              </FormLabel>
                              <FormDescription>
                                {t(
                                  'If default auto group is enabled, newly created tokens start with auto instead of an empty group.'
                                )}
                              </FormDescription>
                            </SettingsSwitchContent>
                            <FormControl>
                              <Switch
                                checked={field.value}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                          </SettingsSwitchItem>
                        )}
                      />
                      <Separator />
                      <FormField
                        control={form.control}
                        name='MaxTokenAutoGroups'
                        render={({ field, fieldState }) => (
                          <FormItem data-invalid={fieldState.invalid}>
                            <FormLabel>
                              {t('Maximum custom groups per token')}
                            </FormLabel>
                            <FormControl>
                              <Input
                                {...safeNumberFieldProps(field)}
                                type='number'
                                min={1}
                                step={1}
                                aria-invalid={fieldState.invalid}
                              />
                            </FormControl>
                            <FormDescription>
                              {t(
                                'Limits only token-specific Auto snapshots. Global Auto inheritance remains unlimited.'
                              )}
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          ) : (
            <SettingsForm onSubmit={form.handleSubmit(onSave)}>
              <FormField
                control={form.control}
                name='UserUsableGroups'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Selectable groups')}</FormLabel>
                    <FormControl>
                      <JsonCodeEditor
                        value={field.value}
                        onChange={field.onChange}
                        name={field.name}
                        onBlur={field.onBlur}
                        textareaRef={field.ref}
                        heightClassName='h-40 min-h-40 max-h-40'
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'JSON map of group → description exposed when users create API keys.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name='AutoGroups'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Auto group order')}</FormLabel>
                    <FormControl>
                      <JsonCodeEditor
                        value={field.value}
                        onChange={field.onChange}
                        name={field.name}
                        onBlur={field.onBlur}
                        textareaRef={field.ref}
                        heightClassName='h-40 min-h-40 max-h-40'
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Priority order for tokens in the auto group. The system tries groups from top to bottom.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name='GroupSpecialUsableGroup'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Special usable group rules')}</FormLabel>
                    <FormControl>
                      <JsonCodeEditor
                        value={field.value}
                        onChange={field.onChange}
                        name={field.name}
                        onBlur={field.onBlur}
                        textareaRef={field.ref}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Nested JSON defining per-group rules for adding (+:), removing (-:), or appending usable groups.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </SettingsForm>
          )}
        </Form>
      </div>
    </SettingsSection>
  )
}
