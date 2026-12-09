'use client'

// 프로젝트 내역 제목 줄 오른쪽 버튼 — 이전 회차에서 이어 만들기 · + 새 프로젝트 (두 탭 공용, 2026-12-08)
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/kit'
import ProjectFormModal from '@/components/projects/ProjectFormModal'

export default function ProjectCreateButtons({ myId }: { myId: string | null }) {
  const router = useRouter()
  const [form, setForm] = useState<'create' | 'continue' | null>(null)
  return (
    <>
      <Button onClick={() => setForm('continue')}>이전 회차에서 이어 만들기</Button>
      <Button variant="primary" onClick={() => setForm('create')}>+ 새 프로젝트</Button>
      {form && <ProjectFormModal mode={form} myId={myId} onClose={() => setForm(null)} onSaved={id => { setForm(null); router.push(`/me/projects/${id}`) }} />}
    </>
  )
}
