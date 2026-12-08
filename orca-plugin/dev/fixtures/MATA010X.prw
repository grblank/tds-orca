#Include "Protheus.ch"
#Include "TopConn.ch"

/*/{Protheus.doc} MATA010X
Rotina de exemplo para a pré-visualização do editor TDS (cp1252).
Inclusão e alteração de produtos, com validação da descrição.
@type function
@author Exemplo
@since 08/12/2026
/*/
User Function MATA010X()
	Local aArea    := GetArea()
	Local cDescri  := "Ação de inclusão — código “padrão”"
	Local nPreco   := 1250.75
	Local lOk      := .T.

	// Validação: descrição obrigatória
	If Empty(cDescri)
		MsgStop("Descrição não informada.", "Atenção")
		lOk := .F.
	EndIf

	If lOk
		DbSelectArea("SB1")
		SB1->(DbSetOrder(1))
		ConOut("Preço: € " + AllTrim(Str(nPreco)))
	EndIf

	RestArea(aArea)
Return lOk
